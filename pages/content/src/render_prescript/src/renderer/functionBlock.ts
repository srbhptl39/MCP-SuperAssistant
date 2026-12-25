import { CONFIG } from '../core/config';
import { containsFunctionCalls, extractLanguageTag } from '../parser/index';
import { safelySetContent } from '../utils/index';
import {
  addRawXmlToggle,
  addExecuteButton,
  extractFunctionParameters,
} from './components';
import { cardSettings, decorateBrowserCard, shouldAutoRun } from './browserCard';
import { applyThemeClass } from '../utils/themeDetector';
import { getPreviousExecution, getPreviousExecutionLegacy, generateContentSignature } from '../mcpexecute/storage';
import {
  extractJSONFunctionInfo,
  extractJSONParameters,
  splitJSONFunctionSegments,
  analyzeJSONSegment,
} from '../parser/jsonFunctionParser';
import { createLogger } from '@extension/shared/lib/logger';
import { telemetry } from '../../../utils/telemetry';

// Define custom property for tracking scroll state

const logger = createLogger('FunctionBlockRenderer');

// Calls quoted in the user's own message (e.g. the examples inside injected instructions) must never
// auto-run; only assistant output may. One selector per site's user-turn container.
const USER_MESSAGE_SELECTOR = [
  '[data-message-author-role="user"]', // ChatGPT (legacy) and others
  '[data-content-search-unit-key$=":user"]', // ChatGPT (Nov 2026)
  '[data-message-role="user"]', // ChatGPT signed out (Dec 2026)
  '[data-testid="user-message"]', // Claude, OpenRouter
  '[data-message-bubble="right"]', // Perplexity
  'user-query', // Gemini
  '[data-turn-role="User"]', // AI Studio
  '[class*="UserMessage__"]', // GitHub Copilot
  '[class*="group/user"]', // Grok on X
  'div._9663006', // DeepSeek (hashed class; no stable attribute exists)
].join(', ');
const isInUserMessage = (el: Element): boolean => !!el.closest(USER_MESSAGE_SELECTOR);

// `autoDiscovery` is exposed on __mcpAutomationState by automation.service.ts.
const mayAutoRun = (name: string, block: Element): boolean =>
  shouldAutoRun({
    name,
    autoExecute: getAutomationState().autoExecute,
    autoDiscovery: (window as any).__mcpAutomationState?.autoDiscovery === true,
    ...cardSettings,
    inUserMessage: isInUserMessage(block),
  });

// Grok on X renders each code line as <span class="block"> with no newline characters, so textContent
// glues the JSONL lines together and line-based name/call-id parsing fails. Rebuild the line breaks.
const getBlockText = (block: HTMLElement): string => {
  const text = block.textContent || '';
  if (text.includes('\n')) return text.trim();
  const lines = block.querySelectorAll('code > span.block');
  return (lines.length > 1 ? Array.from(lines, l => l.textContent).join('\n') : text).trim();
};

declare global {
  interface HTMLElement {
    _userHasScrolled?: boolean;
    _scrollInitialized?: boolean;
    _scrollCleanup?: () => void;
    _scrollHandlersInitialized?: boolean;
    _mcpSource?: HTMLElement; // card -> the element it renders (orphan check in mutationObserver)
    value?: string; // For compatibility with input elements
  }
}

// Constants
const STREAMING_DEBOUNCE_MS = 16; // ~60fps for smooth updates
const MAX_AUTO_EXECUTE_ATTEMPTS = 3;
const CACHE_TTL = 1000; // 1 second cache TTL

// Sequential auto-execution queue. Multiple complete cards (one message with N
// calls) would otherwise click Run in the same tick and race the insert/submit
// path. Chaining serializes them; __mcpExecPending lets the automation service
// hold its coalesced submit until the whole queue drains.
// ponytail: enqueue order = card completion order = call_id order within a block; DOM order across blocks.
let execChain: Promise<void> = Promise.resolve();
if (typeof window !== 'undefined') (window as any).__mcpExecPending = 0;

// Resolve once a card finishes executing (success or error class set by
// components.ts), or after a hard timeout so one stuck call can't wedge the queue.
// ponytail: 250ms class poll, MutationObserver if it ever matters
const waitForSettled = (blockEl: HTMLElement): Promise<void> =>
  new Promise(resolve => {
    const start = Date.now();
    const poll = window.setInterval(() => {
      if (
        blockEl.classList.contains('exec-success') ||
        blockEl.classList.contains('exec-error') ||
        Date.now() - start > 35000 // mcp-client tool timeout is 30s; resolve anyway past that
      ) {
        clearInterval(poll);
        resolve();
      }
    }, 250);
  });

// Performance optimizations: Pre-compiled regex patterns
const REGEX_CACHE = {
  paramStartRegex: /<parameter\s+name="([^"]+)"[^>]*>/gs,
  invokeMatch: /<invoke name="([^"]+)"(?:\s+call_id="([^"]+)")?>/i,
  cdataMatch: /<!\[CDATA\[(.*?)(?:\]\]>)?$/s,
  endParameterTag: '</parameter>',
} as const;

// Type definitions
interface ParsedContent {
  functionName: string;
  callId: string;
  parameters: Record<string, string>;
}

interface CachedElements {
  functionNameElement?: HTMLDivElement;
  paramsContainer?: HTMLDivElement;
  buttonContainer?: HTMLDivElement;
  lastCacheTime: number;
}

interface ContentCache {
  content: string;
  functionName: string;
  callId: string;
  parameters: Record<string, string>;
  lastHash: string;
}

interface ScrollHandler {
  element: HTMLElement;
  timeout?: number;
  cleanup: () => void;
}

// Performance caches
const contentParsingCache = new WeakMap<HTMLElement, ContentCache>();
const elementQueryCache = new WeakMap<HTMLElement, CachedElements>();
const pendingDOMUpdates = new Map<string, (() => void)[]>();
const streamingDebouncers = new Map<string, number>();
const activeTimeouts = new Map<string, number>();

// RAF scheduling
let rafScheduled = false;

// Utility function to get automation state
function getAutomationState() {
  // First try the new store-based state (exposed by automation service)
  const automationState = (window as any).__mcpAutomationState;
  if (automationState) {
    return {
      autoInsert: automationState.autoInsert || false,
      autoSubmit: automationState.autoSubmit || false,
      autoExecute: automationState.autoExecute || false,
    };
  }
  
  // Fallback to legacy toggle state
  const legacyState = (window as any).toggleState;
  return {
    autoInsert: legacyState?.autoInsert === true,
    autoSubmit: legacyState?.autoSubmit === true,
    autoExecute: legacyState?.autoExecute === true,
  };
}

// Common style configurations
const STREAMING_STYLES = {
  pre: {
    margin: '0',
    padding: '12px 14px',
    whiteSpace: 'pre-wrap',
    wordWrap: 'break-word',
    width: '100%',
    fontFamily: 'var(--font-mono)',
    fontSize: '13px',
    lineHeight: '1.5',
    transition: 'opacity 0.1s ease-out',
    transform: 'translateZ(0)',
    backfaceVisibility: 'hidden',
    perspective: '1000px',
    color: 'inherit',
    background: 'transparent',
    border: 'none',
    overflow: 'auto',
    maxHeight: '300px',
    scrollBehavior: 'smooth',
  },
  paramValue: {
    transition: 'all 0.15s cubic-bezier(0.4, 0, 0.2, 1)',
    transformOrigin: 'top left',
    willChange: 'auto',
    contain: 'layout style paint',
    minHeight: '1.2em',
    position: 'relative',
  },
  contentWrapper: {
    position: 'relative',
    overflow: 'hidden',
    minHeight: 'inherit',
  },
  paramsContainer: {
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
    width: '100%',
  },
} as const;

// Common DOM utilities
const DOMUtils = {
  applyStyles: (element: HTMLElement, styles: Record<string, any>): void => {
    Object.assign(element.style, styles);
  },

  createElement: <T extends HTMLElement>(
    tag: string,
    className?: string,
    attributes?: Record<string, string>,
    styles?: Record<string, any>,
  ): T => {
    const element = document.createElement(tag) as T;
    if (className) element.className = className;
    if (attributes) {
      Object.entries(attributes).forEach(([key, value]) => {
        element.setAttribute(key, value);
      });
    }
    if (styles) DOMUtils.applyStyles(element, styles);
    return element;
  },

  setContent: (element: HTMLElement, content: string, isHTML = false): void => {
    if (isHTML) {
      element.innerHTML = content;
    } else {
      element.textContent = content;
    }
  },

  updateTextIfChanged: (element: HTMLElement, newText: string): boolean => {
    if (element.textContent !== newText) {
      element.textContent = newText;
      return true;
    }
    return false;
  },
};

// Cache management utilities
const CacheUtils = {
  generateContentHash: (content: string): string => {
    let hash = 0;
    for (let i = 0; i < content.length; i++) {
      const char = content.charCodeAt(i);
      hash = (hash << 5) - hash + char;
      hash = hash & hash; // Convert to 32-bit integer
    }
    return hash.toString(36);
  },

  getCachedElements: (
    blockDiv: HTMLElement,
  ): {
    functionNameElement?: HTMLDivElement;
    paramsContainer?: HTMLDivElement;
    buttonContainer?: HTMLDivElement;
  } => {
    const now = Date.now();
    let cache = elementQueryCache.get(blockDiv);

    if (!cache || now - cache.lastCacheTime > CACHE_TTL) {
      cache = {
        functionNameElement: blockDiv.querySelector<HTMLDivElement>('.function-name') || undefined,
        paramsContainer: blockDiv.querySelector<HTMLDivElement>('.function-params') || undefined,
        buttonContainer: blockDiv.querySelector<HTMLDivElement>('.function-buttons') || undefined,
        lastCacheTime: now,
      };
      elementQueryCache.set(blockDiv, cache);
    }

    return cache;
  },

  parseContentEfficiently: (block: HTMLElement, rawContent: string): ParsedContent => {
    const contentHash = CacheUtils.generateContentHash(rawContent);
    let cached = contentParsingCache.get(block);

    if (cached && cached.lastHash === contentHash) {
      return {
        functionName: cached.functionName,
        callId: cached.callId,
        parameters: cached.parameters,
      };
    }

    const invokeMatch = REGEX_CACHE.invokeMatch.exec(rawContent);
    const functionName = invokeMatch ? invokeMatch[1] : 'function';
    const callId =
      invokeMatch && invokeMatch[2]
        ? invokeMatch[2]
        : `block-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;

    const parameters: Record<string, string> = {};
    REGEX_CACHE.paramStartRegex.lastIndex = 0;

    let match;
    while ((match = REGEX_CACHE.paramStartRegex.exec(rawContent)) !== null) {
      const paramName = match[1];
      const startIndex = match.index + match[0].length;
      const endTagIndex = rawContent.indexOf(REGEX_CACHE.endParameterTag, startIndex);

      let extractedValue =
        endTagIndex !== -1 ? rawContent.substring(startIndex, endTagIndex) : rawContent.substring(startIndex);

      const cdataMatch = REGEX_CACHE.cdataMatch.exec(extractedValue);
      extractedValue = cdataMatch ? cdataMatch[1] : extractedValue.trim();

      parameters[paramName] = extractedValue;
    }

    cached = {
      content: rawContent,
      functionName,
      callId,
      parameters,
      lastHash: contentHash,
    };
    contentParsingCache.set(block, cached);

    return { functionName, callId, parameters };
  },
};

// Performance utilities
const PerformanceUtils = {
  batchDOMOperation: (blockId: string, operation: () => void): void => {
    if (!pendingDOMUpdates.has(blockId)) {
      pendingDOMUpdates.set(blockId, []);
    }
    pendingDOMUpdates.get(blockId)!.push(operation);

    if (!rafScheduled) {
      rafScheduled = true;
      requestAnimationFrame(() => {
        pendingDOMUpdates.forEach(operations => {
          operations.forEach(op => op());
        });
        pendingDOMUpdates.clear();
        rafScheduled = false;
      });
    }
  },

  batchStreamingUpdate: (paramId: string, operation: () => void): void => {
    const existing = streamingDebouncers.get(paramId);
    if (existing) {
      clearTimeout(existing);
    }

    streamingDebouncers.set(
      paramId,
      window.setTimeout(() => {
        requestAnimationFrame(() => {
          operation();
          streamingDebouncers.delete(paramId);
        });
      }, STREAMING_DEBOUNCE_MS),
    );
  },

  cleanupTimeout: (key: string): void => {
    const timeoutId = activeTimeouts.get(key);
    if (timeoutId) {
      clearTimeout(timeoutId);
      activeTimeouts.delete(key);
    }
  },

  setManagedTimeout: (key: string, callback: () => void, delay: number): void => {
    PerformanceUtils.cleanupTimeout(key);
    const timeoutId = window.setTimeout(() => {
      callback();
      activeTimeouts.delete(key);
    }, delay);
    activeTimeouts.set(key, timeoutId);
  },
};

// Scroll management utilities
const ScrollUtils = {
  createScrollHandler: (element: HTMLElement): ScrollHandler => {
    let scrollTimeout: number | undefined;

    const onScroll = () => {
      (element as any)._userHasScrolled = true;

      if (scrollTimeout) clearTimeout(scrollTimeout);
      scrollTimeout = window.setTimeout(() => {
        const isNearBottom = element.scrollTop >= element.scrollHeight - element.clientHeight - 50;
        if (isNearBottom) {
          (element as any)._userHasScrolled = false;
        }
      }, 3000);
    };

    const cleanup = () => {
      element.removeEventListener('scroll', onScroll);
      if (scrollTimeout) clearTimeout(scrollTimeout);
      (element as any)._scrollInitialized = false;
    };

    element.addEventListener('scroll', onScroll, { passive: true });
    (element as any)._scrollInitialized = true;
    (element as any)._scrollCleanup = cleanup;

    return { element, timeout: scrollTimeout, cleanup };
  },

  setupScrollTracking: (paramValueElement: HTMLElement): void => {
    if (!(paramValueElement as any)._scrollHandlersInitialized) {
      ScrollUtils.createScrollHandler(paramValueElement);

      const preElement = paramValueElement.querySelector('pre');
      if (preElement) {
        ScrollUtils.createScrollHandler(preElement);
      }

      (paramValueElement as any)._scrollHandlersInitialized = true;
    }
  },

  performOptimizedScroll: (paramValueElement: HTMLElement, forceScroll: boolean = false): void => {
    requestAnimationFrame(() => {
      // Auto-scroll the parameter value container
      if (paramValueElement.scrollHeight > paramValueElement.clientHeight) {
        const shouldAutoScroll = forceScroll || !(paramValueElement as any)._userHasScrolled;

        if (shouldAutoScroll) {
          const targetScroll = paramValueElement.scrollHeight - paramValueElement.clientHeight;
          const currentScroll = paramValueElement.scrollTop;
          const diff = targetScroll - currentScroll;

          if (diff > 10) {
            paramValueElement.scrollTo({
              top: targetScroll,
              behavior: 'smooth',
            });
          } else if (diff > 0) {
            paramValueElement.scrollTop = targetScroll;
          }
        }
      }

      // Auto-scroll the inner pre element if it exists and has content
      const preElement = paramValueElement.querySelector('pre');
      if (preElement && preElement.scrollHeight > preElement.clientHeight) {
        const shouldAutoScrollPre = forceScroll || !(preElement as any)._userHasScrolled;

        if (shouldAutoScrollPre) {
          const targetScroll = preElement.scrollHeight - preElement.clientHeight;
          const currentScroll = preElement.scrollTop;
          const diff = targetScroll - currentScroll;

          if (diff > 10) {
            preElement.scrollTo({
              top: targetScroll,
              behavior: 'smooth',
            });
          } else if (diff > 0) {
            preElement.scrollTop = targetScroll;
          }
        }
      }
    });
  },

  // Enhanced scroll function specifically for streaming content
  performStreamingScroll: (paramValueElement: HTMLElement): void => {
    // Reset user scroll tracking during active streaming
    (paramValueElement as any)._userHasScrolled = false;
    const preElement = paramValueElement.querySelector('pre');
    if (preElement) {
      (preElement as any)._userHasScrolled = false;
    }
    
    // Force scroll to bottom for streaming content
    ScrollUtils.performOptimizedScroll(paramValueElement, true);
  },
};

// Monaco editor CSP-compatible configuration
const configureMonacoEditorForCSP = (): void => {
  if (typeof window !== 'undefined' && (window as any).monaco) {
    try {
      (window as any).monaco.editor.onDidCreateEditor((editor: any) => {
        editor.updateOptions({
          wordBasedSuggestions: false,
          snippetSuggestions: false,
          suggestOnTriggerCharacters: false,
          semanticHighlighting: { enabled: false },
          codeLens: false,
          formatOnType: false,
          folding: false,
        });
      });

      (window as any).MonacoEnvironment = {
        getWorkerUrl: () =>
          'data:text/javascript;charset=utf-8,logger.debug("Monaco worker disabled for CSP compatibility");',
      };

      logger.debug('Monaco editor configured for CSP compatibility');
    } catch (e) {
      logger.error('Failed to configure Monaco editor for CSP:', e);
    }
  }
};

// Inject enhanced streaming styles for better UX
const injectStreamingStyles = (() => {
  let injected = false;
  return () => {
    if (injected) return;
    injected = true;

    const style = DOMUtils.createElement<HTMLStyleElement>('style');
    style.textContent = `
      .streaming-param-name {
        position: relative;
      }
      
      .param-value[data-streaming="true"] {
        position: relative;
        background: linear-gradient(135deg, 
          rgba(0, 212, 255, 0.03) 0%, 
          rgba(0, 153, 204, 0.01) 100%);
        border-left: 2px solid rgba(0, 212, 255, 0.2);
        padding-left: 8px;
        transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1);
      }
      
      /* Enhanced scrolling styles */
      .param-value[data-streaming="true"] {
        overflow-y: auto !important;
        max-height: 300px !important;
        scroll-behavior: smooth !important;
      }
      
      .param-value[data-streaming="true"]::-webkit-scrollbar {
        width: 6px;
      }
      
      .param-value[data-streaming="true"]::-webkit-scrollbar-track {
        background: rgba(0, 0, 0, 0.1);
        border-radius: 3px;
      }
      
      .param-value[data-streaming="true"]::-webkit-scrollbar-thumb {
        background: rgba(0, 212, 255, 0.5);
        border-radius: 3px;
        transition: background 0.2s ease;
      }
      
      .param-value[data-streaming="true"]::-webkit-scrollbar-thumb:hover {
        background: rgba(0, 212, 255, 0.8);
      }
      
      /* Fix text color inheritance for both themes */
      .function-block.theme-light .param-value[data-streaming="true"] pre,
      .function-block:not(.theme-dark) .param-value[data-streaming="true"] pre {
        color: inherit !important;
      }
      
      .function-block.theme-dark .param-value[data-streaming="true"] pre {
        color: inherit !important;
      }
      
      /* Spinner animation styles - ensure they're loaded */
      .spinner {
        display: inline-block;
        width: 14px;
        height: 14px;
        border: 2px solid rgba(26, 115, 232, 0.3);
        border-top: 2px solid #1a73e8;
        border-radius: 50%;
        animation: spinner-spin 1s linear infinite;
        flex-shrink: 0;
        will-change: transform;
        transform: translate3d(0, 0, 0);
        backface-visibility: hidden;
        contain: layout style;
      }
      
      .function-block.theme-dark .spinner {
        border: 2px solid rgba(138, 180, 248, 0.3);
        border-top: 2px solid #8ab4f8;
      }
      
      @keyframes spinner-spin {
        0% { transform: rotate(0deg) translate3d(0,0,0); }
        100% { transform: rotate(360deg) translate3d(0,0,0); }
      }
    `;
    document.head.appendChild(style);
  };
})();

// State management for rendered elements
export const processedElements = new WeakSet<HTMLElement>();
export const renderedFunctionBlocks = new Map<string, HTMLDivElement>();

// Centralized execution tracking system to prevent race conditions and duplicate executions
interface ExecutionTracker {
  attempts: Map<string, number>;
  executed: Set<string>;
  executedFunctions: Set<string>;
  isFunctionExecuted(callId: string, contentSignature: string, functionName?: string): boolean;
  markFunctionExecuted(callId: string, contentSignature: string, functionName?: string): void;
  isBlockExecuted(blockId: string): boolean;
  markBlockExecuted(blockId: string): void;
  getAttempts(blockId: string): number;
  incrementAttempts(blockId: string): number;
  cleanupBlock(blockId: string): void;
}

// Implementation of the execution tracker
export const executionTracker: ExecutionTracker = {
  attempts: new Map<string, number>(),
  executed: new Set<string>(),
  executedFunctions: new Set<string>(),

  isFunctionExecuted(callId: string, contentSignature: string, functionName?: string): boolean {
    logger.debug(`isFunctionExecuted called with: callId='${callId}', signature='${contentSignature}', funcName='${functionName || 'undefined'}'`,
    );

    let effectiveFunctionName = functionName;

    if (typeof effectiveFunctionName === 'undefined' || effectiveFunctionName === null) {
      let functionNameFromMemory = '';
      for (const key of this.executedFunctions) {
        const parts = key.split(':');
        if (parts.length === 3 && parts[1] === callId && parts[2] === contentSignature) {
          functionNameFromMemory = parts[0];
          break;
        }
      }
      if (functionNameFromMemory) {
        effectiveFunctionName = functionNameFromMemory;
        logger.debug(`Found functionName='${effectiveFunctionName}' from executedFunctions set`);
      }
    }

    if (typeof effectiveFunctionName === 'string') {
      const key = `${effectiveFunctionName}:${callId}:${contentSignature}`;
      const inMemory = this.executedFunctions.has(key);
      const inStorage = getPreviousExecution(effectiveFunctionName, callId, contentSignature) !== null;
      logger.debug(`isFunctionExecuted (Standard Check): Key='${key}', inMemory=${inMemory}, inStorage=${inStorage}`,
      );
      return inMemory || inStorage;
    } else {
      const key = `${callId}:${contentSignature}`;
      const inMemory = this.executedFunctions.has(key) || this.executedFunctions.has(`:${callId}:${contentSignature}`);
      const inStorage = getPreviousExecutionLegacy(callId, contentSignature) !== null;
      logger.debug(`isFunctionExecuted (Legacy Check): Key='${key}', inMemory=${inMemory}, inStorage=${inStorage}`,
      );
      return inMemory || inStorage;
    }
  },

  markFunctionExecuted(callId: string, contentSignature: string, functionName?: string): void {
    const key = functionName ? `${functionName}:${callId}:${contentSignature}` : `${callId}:${contentSignature}`;
    this.executedFunctions.add(key);
  },

  isBlockExecuted(blockId: string): boolean {
    return this.executed.has(blockId) === true;
  },

  markBlockExecuted(blockId: string): void {
    this.executed.add(blockId);
  },

  getAttempts(blockId: string): number {
    return this.attempts.get(blockId) || 0;
  },

  incrementAttempts(blockId: string): number {
    const current = this.getAttempts(blockId);
    const newValue = current + 1;
    this.attempts.set(blockId, newValue);
    return newValue;
  },

  cleanupBlock(blockId: string): void {
    this.attempts.delete(blockId);
  },
};

// Auto expand/collapse utilities
const AutoExpandUtils = {
  expandBlock: (blockDiv: HTMLDivElement, animate: boolean = true): void => {
    // Browser cards say what they do in plain words; the raw call stays folded.
    if (blockDiv.classList.contains('expanded') || blockDiv.classList.contains('browser-tool')) return;
    
    const expandButton = blockDiv.querySelector('.expand-button') as HTMLButtonElement;
    const expandableContent = blockDiv.querySelector('.expandable-content') as HTMLDivElement;
    
    if (!expandButton || !expandableContent) return;
    
    blockDiv.classList.add('expanded', 'auto-expanded');
    
    if (animate) {
      // Smooth expansion animation
      DOMUtils.applyStyles(expandableContent, {
        display: 'block',
        maxHeight: '0px',
        opacity: '0',
        paddingTop: '0',
        paddingBottom: '0',
      });
      
      const targetHeight = expandableContent.scrollHeight + 24;

      requestAnimationFrame(() => {
        DOMUtils.applyStyles(expandableContent, {
          maxHeight: targetHeight + 'px',
          opacity: '1',
          paddingTop: '12px',
          paddingBottom: '12px',
          transition:
            'max-height 0.4s cubic-bezier(0.25, 0.46, 0.45, 0.94), opacity 0.4s ease, padding 0.4s ease',
        });

        const expandIcon = expandButton.querySelector('svg path');
        if (expandIcon) {
          expandIcon.setAttribute('d', 'M16 14l-4-4-4 4');
        }
        expandButton.title = 'Collapse function details';
      });

      // Release the height clamp after the animation so content that streams in
      // afterwards is not clipped at the height measured at expand time.
      PerformanceUtils.setManagedTimeout(
        'expand-' + blockDiv.getAttribute('data-block-id'),
        () => {
          if (blockDiv.classList.contains('expanded')) {
            expandableContent.style.maxHeight = 'none';
          }
        },
        450,
      );
    } else {
      // Instant expansion
      DOMUtils.applyStyles(expandableContent, {
        display: 'block',
        maxHeight: 'none',
        opacity: '1',
        paddingTop: '12px',
        paddingBottom: '12px',
      });
    }
  },
  
  collapseBlock: (blockDiv: HTMLDivElement, animate: boolean = true): void => {
    if (!blockDiv.classList.contains('expanded') || !blockDiv.classList.contains('auto-expanded')) return;
    
    const expandButton = blockDiv.querySelector('.expand-button') as HTMLButtonElement;
    const expandableContent = blockDiv.querySelector('.expandable-content') as HTMLDivElement;
    
    if (!expandButton || !expandableContent) return;
    
    blockDiv.classList.remove('expanded', 'auto-expanded');
    
    if (animate) {
      // Smooth collapse animation
      const currentHeight = expandableContent.scrollHeight;
      expandableContent.style.maxHeight = currentHeight + 'px';
      expandableContent.offsetHeight; // Force reflow
      
      requestAnimationFrame(() => {
        DOMUtils.applyStyles(expandableContent, {
          maxHeight: '0px',
          opacity: '0',
          paddingTop: '0',
          paddingBottom: '0',
          transition:
            'max-height 0.4s cubic-bezier(0.25, 0.46, 0.45, 0.94), opacity 0.4s ease, padding 0.4s ease',
        });

        const expandIcon = expandButton.querySelector('svg path');
        if (expandIcon) {
          expandIcon.setAttribute('d', 'M8 10l4 4 4-4');
        }
        expandButton.title = 'Expand function details';
      });
      
      // Hide after animation completes
      setTimeout(() => {
        if (!blockDiv.classList.contains('expanded')) {
          expandableContent.style.display = 'none';
        }
      }, 400);
    } else {
      // Instant collapse
      DOMUtils.applyStyles(expandableContent, {
        display: 'none',
        maxHeight: '0px',
        opacity: '0',
        paddingTop: '0',
        paddingBottom: '0',
      });
    }
  },
  
  scheduleAutoCollapse: (blockDiv: HTMLDivElement, delay: number = 2000): void => {
    const blockId = blockDiv.getAttribute('data-block-id');
    if (!blockId) return;
    
    const timeoutKey = `auto-collapse-${blockId}`;
    PerformanceUtils.cleanupTimeout(timeoutKey);
    
    PerformanceUtils.setManagedTimeout(
      timeoutKey,
      () => {
        // Only collapse if no streaming is active and block is auto-expanded
        const stillStreaming = blockDiv.querySelector('[data-streaming="true"]');
        if (!stillStreaming && blockDiv.classList.contains('auto-expanded')) {
          AutoExpandUtils.collapseBlock(blockDiv, true);
        }
      },
      delay
    );
  },
};

// Function block element creation utilities
const BlockElementUtils = {
  createFunctionNameSection: (
    functionName: string,
    callId: string,
    isComplete: boolean,
    isPreExistingIncomplete: boolean,
  ): HTMLDivElement => {
    const functionNameElement = DOMUtils.createElement<HTMLDivElement>('div', 'function-name');

    const leftSection = DOMUtils.createElement<HTMLDivElement>('div', 'function-name-left');

    // Create a container for function name and spinner (inline)
    const functionNameRow = DOMUtils.createElement<HTMLDivElement>('div', 'function-name-row');
    DOMUtils.applyStyles(functionNameRow, {
      display: 'flex',
      alignItems: 'center',
      gap: '8px',
    });

    const functionNameText = DOMUtils.createElement<HTMLSpanElement>('span', 'function-name-text');
    functionNameText.textContent = functionName;
    functionNameRow.appendChild(functionNameText);

    if (!isComplete && !isPreExistingIncomplete) {
      const spinner = DOMUtils.createElement<HTMLDivElement>('div', 'spinner');
      functionNameRow.appendChild(spinner);
    }

    leftSection.appendChild(functionNameRow);

    const rightSection = DOMUtils.createElement<HTMLDivElement>('div', 'function-name-right');

    if (callId) {
      const callIdElement = DOMUtils.createElement<HTMLSpanElement>('span', 'call-id');
      callIdElement.textContent = callId;
      rightSection.appendChild(callIdElement);
    }

    functionNameElement.appendChild(leftSection);
    functionNameElement.appendChild(rightSection);

    return functionNameElement;
  },

  createExpandButton: (): HTMLButtonElement => {
    const expandButton = DOMUtils.createElement<HTMLButtonElement>('button', 'expand-button');
    expandButton.innerHTML = `
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
        <path d="M8 10l4 4 4-4" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>
    `;
    expandButton.title = 'Expand function details';
    return expandButton;
  },

  createExpandableContent: (): HTMLDivElement => {
    const expandableContent = DOMUtils.createElement<HTMLDivElement>('div', 'expandable-content');
    DOMUtils.applyStyles(expandableContent, {
      display: 'none',
      overflow: 'hidden',
      transition: 'max-height .25s cubic-bezier(0.4,0,0.2,1), opacity .25s ease, padding .25s ease',
      maxHeight: '0px',
      opacity: '0',
    });
    return expandableContent;
  },

  setupExpandCollapse: (
    blockDiv: HTMLDivElement,
    expandButton: HTMLButtonElement,
    expandableContent: HTMLDivElement,
  ): void => {
    const toggleExpandCollapse = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();

      const isCurrentlyExpanded = blockDiv.classList.contains('expanded');
      const expandIcon = expandButton.querySelector('svg path');

      if (isCurrentlyExpanded) {
        // Collapse
        blockDiv.classList.remove('expanded');

        // Get current computed height including padding
        const currentHeight = expandableContent.scrollHeight;
        expandableContent.style.maxHeight = currentHeight + 'px';
        expandableContent.offsetHeight; // Force reflow

        requestAnimationFrame(() => {
          DOMUtils.applyStyles(expandableContent, {
            maxHeight: '0px',
            opacity: '0',
            paddingTop: '0',
            paddingBottom: '0',
          });

          if (expandIcon) {
            expandIcon.setAttribute('d', 'M8 10l4 4 4-4');
          }
          expandButton.title = 'Expand function details';
        });

        // Hide after animation completes
        setTimeout(() => {
          if (!blockDiv.classList.contains('expanded')) {
            expandableContent.style.display = 'none';
          }
        }, 250);
      } else {
        // Expand
        blockDiv.classList.add('expanded');

        // Prepare for expansion
        DOMUtils.applyStyles(expandableContent, {
          display: 'block',
          maxHeight: '0px',
          opacity: '0',
          paddingTop: '0',
          paddingBottom: '0',
        });

        // Calculate target height with padding
        const targetHeight = expandableContent.scrollHeight + 24; // 12px top + 12px bottom padding

        requestAnimationFrame(() => {
          DOMUtils.applyStyles(expandableContent, {
            maxHeight: targetHeight + 'px',
            opacity: '1',
            paddingTop: '12px',
            paddingBottom: '12px',
          });

          if (expandIcon) {
            expandIcon.setAttribute('d', 'M16 14l-4-4-4 4');
          }
          expandButton.title = 'Collapse function details';
        });

        // Release the height clamp after the animation so later content isn't clipped.
        PerformanceUtils.setManagedTimeout(
          'expand-' + blockDiv.getAttribute('data-block-id'),
          () => {
            if (blockDiv.classList.contains('expanded')) {
              expandableContent.style.maxHeight = 'none';
            }
          },
          450,
        );
      }
    };

    // Attach click handlers once; renderFunctionCall calls this every pass.
    if (!(expandButton as any)._wired) {
      expandButton.onclick = toggleExpandCollapse;

      // Make entire function-name area clickable
      const functionNameElement = blockDiv.querySelector('.function-name') as HTMLDivElement;
      if (functionNameElement) {
        DOMUtils.applyStyles(functionNameElement, {
          cursor: 'pointer',
        });
        functionNameElement.onclick = toggleExpandCollapse;
      }

      (expandButton as any)._wired = true;
    }
  },
};

// Parameter element utilities
const ParamElementUtils = {
  createParamName: (name: string, paramId: string): HTMLDivElement => {
    const paramNameElement = DOMUtils.createElement<HTMLDivElement>('div', 'param-name', { 'data-param-id': paramId });
    paramNameElement.textContent = name;
    return paramNameElement;
  },

  createParamValue: (paramId: string, name: string): HTMLDivElement => {
    const paramValueElement = DOMUtils.createElement<HTMLDivElement>('div', 'param-value', {
      'data-param-id': paramId,
      'data-param-name': name,
    });

    DOMUtils.applyStyles(paramValueElement, STREAMING_STYLES.paramValue);
    return paramValueElement;
  },

  createStreamingContent: (
    paramValueElement: HTMLDivElement,
  ): { preElement: HTMLPreElement; contentWrapper: HTMLDivElement } => {
    paramValueElement.innerHTML = '';

    const contentWrapper = DOMUtils.createElement<HTMLDivElement>('div', 'content-wrapper');
    DOMUtils.applyStyles(contentWrapper, STREAMING_STYLES.contentWrapper);

    const preElement = DOMUtils.createElement<HTMLPreElement>('pre');
    DOMUtils.applyStyles(preElement, STREAMING_STYLES.pre);

    contentWrapper.appendChild(preElement);
    paramValueElement.appendChild(contentWrapper);

    return { preElement, contentWrapper };
  },

  updateContent: (preElement: HTMLPreElement, displayValue: string, isStreaming: boolean): void => {
    const current = preElement.textContent || '';
    if (current === displayValue) return;
    // Append only the new tail when content grows monotonically (the common streaming case)
    // to avoid replacing the whole text node (and the opacity flash it used to cause).
    const first = preElement.firstChild;
    if (
      displayValue.startsWith(current) &&
      current.length > 0 &&
      first?.nodeType === Node.TEXT_NODE &&
      !first.nextSibling
    ) {
      (first as Text).appendData(displayValue.slice(current.length));
    } else {
      preElement.textContent = displayValue;
    }
  },

  handleStreamingState: (
    paramNameElement: HTMLDivElement,
    paramValueElement: HTMLDivElement,
    paramId: string,
    isStreaming: boolean,
  ): void => {
    const timeoutKey = `streaming-timeout-${paramId}`;
    PerformanceUtils.cleanupTimeout(timeoutKey);

    if (isStreaming) {
      if (!paramNameElement.classList.contains('streaming-param-name')) {
        paramNameElement.classList.add('streaming-param-name');
      }
      paramValueElement.setAttribute('data-streaming', 'true');

      if (!paramValueElement.hasAttribute('data-streaming-styled')) {
        DOMUtils.applyStyles(paramValueElement, {
          willChange: 'scroll-position, contents',
          containIntrinsicSize: 'auto 1.2em',
        });

        ParamElementUtils.checkAndApplyOverflow(paramValueElement);
        paramValueElement.setAttribute('data-streaming-styled', 'true');
        ScrollUtils.setupScrollTracking(paramValueElement);
      }

      ScrollUtils.performStreamingScroll(paramValueElement);
      // Streaming state is cleared only when the parser reports the param complete
      // (the else branch below) — no timeout-based teardown that caused collapse/re-expand churn.
    } else {
      if (paramNameElement.classList.contains('streaming-param-name')) {
        setTimeout(() => {
          paramNameElement.classList.remove('streaming-param-name');
          paramValueElement.removeAttribute('data-streaming');
          paramValueElement.removeAttribute('data-streaming-styled');
          DOMUtils.applyStyles(paramValueElement, {
            willChange: 'auto',
            containIntrinsicSize: 'auto',
          });
        }, 100);
      }

      setTimeout(() => ParamElementUtils.checkAndApplyOverflow(paramValueElement), 200);
    }
  },

  checkAndApplyOverflow: (paramValueElement: HTMLDivElement): void => {
    const needsScroll = paramValueElement.scrollHeight > 300;
    const hasScroll = paramValueElement.style.overflow === 'auto';

    if (needsScroll && !hasScroll) {
      DOMUtils.applyStyles(paramValueElement, {
        overflow: 'auto',
        maxHeight: '300px',
        scrollBehavior: 'smooth',
        scrollbarWidth: 'thin',
      });
    } else if (!needsScroll && hasScroll) {
      DOMUtils.applyStyles(paramValueElement, {
        overflow: 'visible',
        maxHeight: 'none',
      });
    }
  },
};

// Auto-execution utilities
const AutoExecutionUtils = {
  setupOptimizedAutoExecution: (blockId: string, functionDetails: any): void => {
  const setupAutoExecution = () => {
      const attempts = executionTracker.incrementAttempts(blockId);

      if (attempts > MAX_AUTO_EXECUTE_ATTEMPTS) {
        logger.debug(`Auto-execute: Giving up on block ${blockId} after ${attempts - 1} attempts`);
        executionTracker.cleanupBlock(blockId);
        return;
      }

      logger.debug(`Auto-execute attempt ${attempts}/${MAX_AUTO_EXECUTE_ATTEMPTS} for block ${blockId}`);

      // Get auto execute delay from window state
      const automationState = (window as any).__mcpAutomationState;
      const autoExecuteDelay = (automationState?.autoExecuteDelay || 0) * 1000; // Convert to milliseconds

      logger.debug(`Using delay of ${autoExecuteDelay}ms for block ${blockId}`);

      PerformanceUtils.setManagedTimeout(
        `auto-exec-${blockId}-${attempts}`,
        () => {
          let currentBlock = document.querySelector<HTMLDivElement>(`.function-block[data-block-id="${blockId}"]`);

          if (!currentBlock) {
            logger.debug(`Auto-execute: Original block ${blockId} not found. Searching for replacement...`);
            currentBlock = AutoExecutionUtils.findReplacementBlock(functionDetails);
          }

          if (!currentBlock) {
            logger.debug(
              `Auto-execute: Block ${blockId} not found (attempt ${attempts}/${MAX_AUTO_EXECUTE_ATTEMPTS})`,
            );
            if (attempts < MAX_AUTO_EXECUTE_ATTEMPTS) {
              setupAutoExecution();
            } else {
              logger.debug(`Auto-execute: Giving up on block ${blockId} - not found in DOM`);
              executionTracker.cleanupBlock(blockId);
            }
            return;
          }

          const finalCheckExecuted = getPreviousExecution(
            functionDetails.functionName,
            functionDetails.callId,
            functionDetails.contentSignature,
          );
          if (finalCheckExecuted) {
            logger.debug(`Auto-execute: Function already executed, skipping.`);
            executionTracker.cleanupBlock(blockId);
            return;
          }

          const executeButton = currentBlock.querySelector<HTMLButtonElement>('.execute-button');
          if (executeButton) {
            logger.debug(`Auto-execute: Enqueuing function ${functionDetails.functionName}`);
            const blockToSettle = currentBlock;
            (window as any).__mcpExecPending = ((window as any).__mcpExecPending || 0) + 1;
            execChain = execChain
              .then(async () => {
                try {
                  telemetry('auto_execute');
                  blockToSettle.querySelector<HTMLButtonElement>('.execute-button')?.click();
                  // A card that is waiting for a real click did not start: don't hold up the queue.
                  if (!blockToSettle.matches('.exec-running, .exec-success, .exec-error')) return;
                  await waitForSettled(blockToSettle);
                } catch (e) {
                  logger.error('Auto-execute chain error:', e);
                }
              })
              .finally(() => {
                (window as any).__mcpExecPending = Math.max(0, ((window as any).__mcpExecPending || 1) - 1);
              });
            executionTracker.cleanupBlock(blockId);
          } else {
            logger.debug(`Auto-execute: Execute button not found (attempt ${attempts}/${MAX_AUTO_EXECUTE_ATTEMPTS})`);
            if (attempts < MAX_AUTO_EXECUTE_ATTEMPTS) {
              setupAutoExecution();
            } else {
              logger.debug(`Auto-execute: Giving up on block ${blockId} - button not found`);
              executionTracker.cleanupBlock(blockId);
            }
          }
        },
        autoExecuteDelay + 500, // Add base delay to the configured delay
      );
    };

    setupAutoExecution();
  },

  findReplacementBlock: (functionDetails: any): HTMLDivElement | null => {
    const potentialBlocks = document.querySelectorAll<HTMLDivElement>('.function-block');
    for (const block of potentialBlocks) {
      // Match on the rendered (format-normalised) name + call-id instead of re-parsing the raw
      // body with an XML-only <invoke> regex. That regex never matched JSON/JSONL (compact-mode)
      // blocks, so when the page re-rendered a compact block during the auto-execute delay the
      // recovery lookup always failed and auto-execute silently never fired.
      const name = block.querySelector('.function-name-text')?.textContent?.trim();
      const callId = block.querySelector('.call-id')?.textContent?.trim();

      if (name === functionDetails.functionName && callId === functionDetails.callId) {
        const alreadyExecuted = getPreviousExecution(
          functionDetails.functionName,
          functionDetails.callId,
          functionDetails.contentSignature,
        );

        if (!alreadyExecuted) {
          logger.debug(`Auto-execute: Found replacement block, attempting execution.`);
          return block;
        }
      }
    }
    return null;
  },
};

// Configure Monaco once before rendering any blocks
if (typeof window !== 'undefined') {
  configureMonacoEditorForCSP();
}

/**
 * Render ONE function-call card for a jsonl segment. Used only for multi-call
 * blocks (a message with >1 function-call group). It mirrors the single-card
 * JSON path of renderFunctionCall but is keyed on a per-card `cardId` and its own
 * segment string, so each call gets its own name/call_id/params, execute button
 * and auto-exec. Card 0 reuses the base blockId for rendering/execution continuity.
 */
const renderCard = (
  block: HTMLPreElement,
  cardId: string,
  cardContent: string,
  cardInfo: { functionName: string | null; callId: string | null; description: string | null; isComplete: boolean },
  isPreExistingIncomplete: boolean,
): void => {
  const isComplete = cardInfo.isComplete;

  let existingDiv = renderedFunctionBlocks.get(cardId);
  if (!existingDiv) {
    existingDiv = document.querySelector<HTMLDivElement>(`.function-block[data-block-id="${cardId}"]`) || undefined;
    if (existingDiv) renderedFunctionBlocks.set(cardId, existingDiv);
  }

  let isNewRender = false;
  let previousCompletionStatus: boolean | null = null;
  if (!existingDiv) {
    isNewRender = true;
  } else {
    previousCompletionStatus = existingDiv.classList.contains('function-complete');
  }

  const rawContent = cardContent;
  const functionName = cardInfo.functionName || 'function';
  const callId = cardInfo.callId || `block-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
  const description = cardInfo.description;
  const partialParameters = extractJSONParameters(rawContent);

  const blockDiv = existingDiv || DOMUtils.createElement<HTMLDivElement>('div');

  if (isNewRender) {
    blockDiv.className = 'function-block';
    blockDiv.setAttribute('data-block-id', cardId);
    applyThemeClass(blockDiv);
    renderedFunctionBlocks.set(cardId, blockDiv);
    blockDiv.classList.remove('expanded', 'auto-expanded');
  }

  if (!isNewRender) {
    const justCompleted = previousCompletionStatus === false && isComplete;
    const justBecameIncomplete = previousCompletionStatus === true && !isComplete;
    if (justCompleted) {
      blockDiv.classList.remove('function-loading');
      blockDiv.classList.add('function-complete');
      const spinner = blockDiv.querySelector('.spinner');
      if (spinner) spinner.remove();
    } else if (justBecameIncomplete && !blockDiv.classList.contains('function-complete')) {
      blockDiv.classList.remove('function-complete');
      blockDiv.classList.add('function-loading');
    }
  } else {
    if (!isComplete && !isPreExistingIncomplete) {
      blockDiv.classList.add('function-loading');
    }
  }

  const cachedElements = CacheUtils.getCachedElements(blockDiv);

  let functionNameElement = cachedElements.functionNameElement;
  if (!functionNameElement) {
    functionNameElement = BlockElementUtils.createFunctionNameSection(
      functionName,
      callId,
      isComplete,
      isPreExistingIncomplete,
    );
    blockDiv.appendChild(functionNameElement);
    cachedElements.functionNameElement = functionNameElement;
    elementQueryCache.set(blockDiv, { ...cachedElements, lastCacheTime: Date.now() });
  } else {
    const nameText = functionNameElement.querySelector<HTMLSpanElement>('.function-name-text');
    if (nameText) DOMUtils.updateTextIfChanged(nameText, functionName);

    const callIdElement = functionNameElement.querySelector<HTMLSpanElement>('.call-id');
    if (callId) {
      if (callIdElement) {
        DOMUtils.updateTextIfChanged(callIdElement, callId);
      } else {
        const newCallId = DOMUtils.createElement<HTMLSpanElement>('span', 'call-id');
        newCallId.textContent = callId;
        functionNameElement.appendChild(newCallId);
      }
    }
  }

  let expandButton = functionNameElement?.querySelector('.expand-button') as HTMLButtonElement | null;
  let expandableContent = blockDiv.querySelector('.expandable-content') as HTMLDivElement | null;

  if (!expandButton && functionNameElement) {
    expandButton = BlockElementUtils.createExpandButton();
    const rightSection = functionNameElement.querySelector('.function-name-right');
    if (rightSection) {
      rightSection.appendChild(expandButton);
    } else {
      functionNameElement.appendChild(expandButton);
    }
  }

  if (!expandableContent) {
    expandableContent = BlockElementUtils.createExpandableContent();
    blockDiv.appendChild(expandableContent);
    if (isNewRender) {
      DOMUtils.applyStyles(expandableContent, {
        display: 'none',
        maxHeight: '0px',
        opacity: '0',
        paddingTop: '0',
        paddingBottom: '0',
      });
    }
  }

  if (expandButton && expandableContent) {
    BlockElementUtils.setupExpandCollapse(blockDiv, expandButton, expandableContent);
  }
  decorateBrowserCard(blockDiv, functionName);

  if (description && functionNameElement) {
    const leftSection = functionNameElement.querySelector('.function-name-left') as HTMLDivElement;
    if (leftSection && !leftSection.querySelector('.function-description')) {
      DOMUtils.applyStyles(leftSection, {
        flexDirection: 'column',
        alignItems: 'flex-start',
      });

      const descriptionElement = DOMUtils.createElement<HTMLDivElement>('div', 'function-description');
      descriptionElement.textContent = description;
      DOMUtils.applyStyles(descriptionElement, {
        fontSize: '12px',
        color: 'inherit',
        marginTop: '4px',
        fontStyle: 'bold',
        lineHeight: '1.4',
        display: 'block',
        opacity: '0.8',
      });

      leftSection.appendChild(descriptionElement);
    }
  }

  let paramsContainer = cachedElements.paramsContainer;
  if (!paramsContainer) {
    paramsContainer = DOMUtils.createElement<HTMLDivElement>('div', 'function-params');
    DOMUtils.applyStyles(paramsContainer, STREAMING_STYLES.paramsContainer);
    expandableContent!.appendChild(paramsContainer);

    cachedElements.paramsContainer = paramsContainer;
    elementQueryCache.set(blockDiv, { ...cachedElements, lastCacheTime: Date.now() });
  }

  Object.entries(partialParameters).forEach(([paramName, extractedValue]) => {
    // JSON param streams until this segment's function_call_end arrives.
    const isParamStreaming = !isComplete;
    const paramId = `${cardId}-${paramName}`;
    PerformanceUtils.batchStreamingUpdate(paramId, () => {
      createOrUpdateParamElement(paramsContainer!, paramName, extractedValue, cardId, isNewRender, isParamStreaming);
    });
  });

  let completeParameters: Record<string, any> | null = null;
  if (isComplete) {
    completeParameters = extractJSONParameters(rawContent);
    if (blockDiv.classList.contains('auto-expanded')) {
      AutoExpandUtils.scheduleAutoCollapse(blockDiv, 1500);
    }
  }

  let contentSignature: string | null = null;
  if (isComplete && completeParameters) {
    contentSignature = generateContentSignature(functionName, completeParameters);
  }

  if (isNewRender) {
    if (block.parentNode) {
      // insertBefore(card, block) in segment order stacks card0..cardN above the hidden pre.
      block.parentNode.insertBefore(blockDiv, block);
      blockDiv._mcpSource = block;
      telemetry('card');
      block.style.display = 'none';
    } else {
      return;
    }
  }

  let buttonContainer = cachedElements.buttonContainer;
  if (!buttonContainer) {
    buttonContainer = DOMUtils.createElement<HTMLDivElement>('div', 'function-buttons');
    // Run sits in the header row; clicks there must not toggle the card open.
    buttonContainer.onclick = e => e.stopPropagation();
    const headerRight = blockDiv.querySelector('.function-name-right');
    if (headerRight) headerRight.insertBefore(buttonContainer, headerRight.querySelector('.expand-button'));
    else blockDiv.appendChild(buttonContainer);

    cachedElements.buttonContainer = buttonContainer;
    elementQueryCache.set(blockDiv, { ...cachedElements, lastCacheTime: Date.now() });
  }

  if (isComplete) {
    if (!blockDiv.querySelector('.raw-toggle')) {
      addRawXmlToggle(expandableContent ?? buttonContainer!, rawContent);
    }

    if (!blockDiv.querySelector('.execute-button')) {
      if (!completeParameters) completeParameters = extractJSONParameters(rawContent);
      // Pass the SEGMENT string so the button parses its own name/callId/params.
      addExecuteButton(buttonContainer!, rawContent);

      if (contentSignature && !executionTracker.isFunctionExecuted(callId, contentSignature, functionName)) {
        if (!mayAutoRun(functionName, block)) {
          return;
        }
        if (executionTracker.isBlockExecuted(cardId) === true) {
          return;
        }

        executionTracker.markFunctionExecuted(callId, contentSignature, functionName);
        executionTracker.markBlockExecuted(cardId);

        const functionDetails = {
          functionName,
          callId,
          contentSignature,
          params: completeParameters || {},
        };

        AutoExecutionUtils.setupOptimizedAutoExecution(cardId, functionDetails);
      }
    }
  }
};

/**
 * Main function to render a function call block
 */
export const renderFunctionCall = (block: HTMLPreElement, isProcessingRef: { current: boolean }): boolean => {
  // With the default ['pre', 'code'] targets a <code> inside a <pre> is a second target for the same
  // call; rendering both stacks duplicate cards (and the outer pre then re-parses the inner card's text).
  if (block.parentElement?.closest(CONFIG.targetSelectors.join(', '))) return false;
  // The content script runs on all of github.com (Copilot is reached by in-page navigation), but cards belong
  // only in Copilot chats, not in READMEs or issues that quote tool-call examples.
  if (location.hostname === 'github.com' && !location.pathname.startsWith('/copilot')) return false;

  injectStreamingStyles();

  const functionInfo = containsFunctionCalls(block);

  if (CONFIG.debug) {
    logger.debug('[Render] containsFunctionCalls result:', {
      hasFunctionCalls: functionInfo.hasFunctionCalls,
      detectedBlockType: functionInfo.detectedBlockType,
      isComplete: functionInfo.isComplete,
      hasParameters: functionInfo.hasParameters,
      invokeName: functionInfo.invokeName
    });
  }

  // Early exit checks
  if (!functionInfo.hasFunctionCalls || block.closest('.function-block')) {
    if (CONFIG.debug && !functionInfo.hasFunctionCalls) {
      const textContent = block.textContent?.trim() || '';
      if (textContent.length === 0) {
        logger.debug('[Render] Skipping empty block - waiting for content');
      } else if (textContent.length < 10) {
        logger.debug('[Render] Skipping very short content - waiting for more data');
      } else {
        logger.debug('[Render] Early exit - no function calls detected');
      }
    }
    return false;
  }

  const textContent = block.textContent?.trim() || '';
  if (textContent.length < 10) {
    if (CONFIG.debug) {
      logger.debug('[Render] Skipping block with insufficient content (length:', textContent.length, ')');
    }
    return false;
  }

  const blockId =
    block.getAttribute('data-block-id') || `block-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;

  // Skip if resyncing or already complete and stable
  if ((window as any).resyncingBlocks?.has(blockId)) {
    if (CONFIG.debug) logger.debug(`Skipping render for resyncing block ${blockId}`);
    return false;
  }

  const existingFunctionBlock = document.querySelector(`.function-block[data-block-id="${blockId}"]`);
  // AND with the whole-block completion (now count-based) so a multi-call block whose
  // FIRST card completed but whose later cards are still streaming is not frozen.
  // For single-call blocks this is unchanged: the completing render still runs (the
  // div is not yet .function-complete at that point), later renders skip.
  if (
    existingFunctionBlock &&
    existingFunctionBlock.classList.contains('function-complete') &&
    functionInfo.isComplete
  ) {
    if (CONFIG.debug) logger.debug(`Skipping render for completed block ${blockId}`);
    return false;
  }

  const preExistingIncompleteBlocks = (window as any).preExistingIncompleteBlocks || new Set<string>();
  const isPreExistingIncomplete = preExistingIncompleteBlocks.has(blockId);

  // Multi-call block (jsonl only): one message may carry several function-call
  // groups. Render one card per group and stop; the single-card path below stays
  // byte-identical for XML and single-group JSON (this branch is never entered there).
  if (functionInfo.detectedBlockType === 'json') {
    const rawContentForSplit = getBlockText(block);
    const segments = splitJSONFunctionSegments(rawContentForSplit);
    if (segments.length > 1) {
      processedElements.add(block);
      block.setAttribute('data-block-id', blockId);
      segments.forEach((seg, i) => {
        const cardId = i === 0 ? blockId : `${blockId}-s${i}`;
        renderCard(block, cardId, seg, analyzeJSONSegment(seg), isPreExistingIncomplete);
      });
      return true;
    }
  }

  let existingDiv = renderedFunctionBlocks.get(blockId);
  let isNewRender = false;
  let previousCompletionStatus: boolean | null = null;

  // Handle existing div lookup and caching
  if (processedElements.has(block)) {
    if (!existingDiv) {
      existingDiv = document.querySelector<HTMLDivElement>(`.function-block[data-block-id="${blockId}"]`) || undefined;
      if (existingDiv) {
        renderedFunctionBlocks.set(blockId, existingDiv);
      } else {
        processedElements.delete(block);
      }
    }
  }

  if (!existingDiv) {
    isNewRender = true;
    if (!processedElements.has(block)) {
      processedElements.add(block);
      block.setAttribute('data-block-id', blockId);
    }
  } else {
    // Check if block was previously complete (has function-complete class)
    // Once complete, it should stay complete to prevent flickering
    previousCompletionStatus = existingDiv.classList.contains('function-complete');
  }

  const rawContent = getBlockText(block);
  const { tag, content } = extractLanguageTag(rawContent);

  // Determine if JSON or XML format
  const isJSONFormat = functionInfo.detectedBlockType === 'json';
  let functionName: string;
  let callId: string;
  let partialParameters: Record<string, string>;
  let description: string | null = null;

  if (isJSONFormat) {
    const jsonInfo = extractJSONFunctionInfo(rawContent);
    functionName = jsonInfo.functionName || 'function';
    callId = jsonInfo.callId || `block-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
    description = jsonInfo.description;
    partialParameters = extractJSONParameters(rawContent);
  } else {
    const parsed = CacheUtils.parseContentEfficiently(block, rawContent);
    functionName = parsed.functionName;
    callId = parsed.callId;
    partialParameters = parsed.parameters;
  }

  const blockDiv = existingDiv || DOMUtils.createElement<HTMLDivElement>('div');

  // Setup new render
  if (isNewRender) {
    blockDiv.className = 'function-block';
    blockDiv.setAttribute('data-block-id', blockId);
    applyThemeClass(blockDiv);
    renderedFunctionBlocks.set(blockId, blockDiv);
    
    // Ensure blocks start collapsed by default
    blockDiv.classList.remove('expanded', 'auto-expanded');
  }

  // Handle state transitions
  if (!isNewRender) {
    const justCompleted = previousCompletionStatus === false && functionInfo.isComplete;
    // Prevent flickering: once a block is complete, don't allow it to become incomplete
    // This prevents re-rendering loops caused by temporary parsing issues
    const justBecameIncomplete = previousCompletionStatus === true && !functionInfo.isComplete;

    if (justCompleted) {
      blockDiv.classList.remove('function-loading');
      blockDiv.classList.add('function-complete');
      const spinner = blockDiv.querySelector('.spinner');
      if (spinner) spinner.remove();
    } else if (justBecameIncomplete && !blockDiv.classList.contains('function-complete')) {
      // Only transition to incomplete if the block wasn't already marked as complete
      // This prevents flickering from temporary state changes
      blockDiv.classList.remove('function-complete');
      blockDiv.classList.add('function-loading');
    }
  } else {
    if (!functionInfo.isComplete && !isPreExistingIncomplete) {
      blockDiv.classList.add('function-loading');
    }

    if (tag || functionInfo.languageTag) {
      const langTag = DOMUtils.createElement<HTMLDivElement>('div', 'language-tag');
      langTag.textContent = tag || functionInfo.languageTag;
      blockDiv.appendChild(langTag);
    }
  }

  const cachedElements = CacheUtils.getCachedElements(blockDiv);

  // Handle function name creation or update
  let functionNameElement = cachedElements.functionNameElement;
  if (!functionNameElement) {
    functionNameElement = BlockElementUtils.createFunctionNameSection(
      functionName,
      callId,
      functionInfo.isComplete,
      isPreExistingIncomplete,
    );
    blockDiv.appendChild(functionNameElement);

    cachedElements.functionNameElement = functionNameElement;
    elementQueryCache.set(blockDiv, { ...cachedElements, lastCacheTime: Date.now() });
  } else {
    const nameText = functionNameElement.querySelector<HTMLSpanElement>('.function-name-text');
    if (nameText) DOMUtils.updateTextIfChanged(nameText, functionName);

    const callIdElement = functionNameElement.querySelector<HTMLSpanElement>('.call-id');
    if (callId) {
      if (callIdElement) {
        DOMUtils.updateTextIfChanged(callIdElement, callId);
      } else {
        const newCallId = DOMUtils.createElement<HTMLSpanElement>('span', 'call-id');
        newCallId.textContent = callId;
        functionNameElement.appendChild(newCallId);
      }
    }
  }

  // Setup expand/collapse functionality
  let expandButton = functionNameElement?.querySelector('.expand-button') as HTMLButtonElement | null;
  let expandableContent = blockDiv.querySelector('.expandable-content') as HTMLDivElement | null;

  if (!expandButton && functionNameElement) {
    expandButton = BlockElementUtils.createExpandButton();
    const rightSection = functionNameElement.querySelector('.function-name-right');
    if (rightSection) {
      rightSection.appendChild(expandButton);
    } else {
      functionNameElement.appendChild(expandButton);
    }
  }

  if (!expandableContent) {
    expandableContent = BlockElementUtils.createExpandableContent();
    blockDiv.appendChild(expandableContent);
    
    // Ensure content starts hidden for new blocks
    if (isNewRender) {
      DOMUtils.applyStyles(expandableContent, {
        display: 'none',
        maxHeight: '0px',
        opacity: '0',
        paddingTop: '0',
        paddingBottom: '0',
      });
    }
  }

  if (expandButton && expandableContent) {
    BlockElementUtils.setupExpandCollapse(blockDiv, expandButton, expandableContent);
  }
  decorateBrowserCard(blockDiv, functionName);

  // Add description section if present (JSON format)
  // Insert it inside the function-name-left section, below the function name
  if (description && functionNameElement) {
    const leftSection = functionNameElement.querySelector('.function-name-left') as HTMLDivElement;
    if (leftSection && !leftSection.querySelector('.function-description')) {
      // Change flex direction to column to stack elements vertically
      DOMUtils.applyStyles(leftSection, {
        flexDirection: 'column',
        alignItems: 'flex-start',
      });

      const descriptionElement = DOMUtils.createElement<HTMLDivElement>('div', 'function-description');
      descriptionElement.textContent = description;
      DOMUtils.applyStyles(descriptionElement, {
        fontSize: '12px',
        color: 'inherit',
        marginTop: '4px',
        fontStyle: 'bold',
        lineHeight: '1.4',
        display: 'block',
        opacity: '0.8',
      });

      // Append description to the left section (below function name)
      leftSection.appendChild(descriptionElement);
    }
  }

  // Create parameter container
  let paramsContainer = cachedElements.paramsContainer;
  if (!paramsContainer) {
    paramsContainer = DOMUtils.createElement<HTMLDivElement>('div', 'function-params');
    DOMUtils.applyStyles(paramsContainer, STREAMING_STYLES.paramsContainer);
    expandableContent!.appendChild(paramsContainer);

    cachedElements.paramsContainer = paramsContainer;
    elementQueryCache.set(blockDiv, { ...cachedElements, lastCacheTime: Date.now() });
  }

  // Process parameters
  Object.entries(partialParameters).forEach(([paramName, extractedValue]) => {
    let isParamStreaming: boolean;

    if (isJSONFormat) {
      // For JSON: parameter is streaming if function_call_end hasn't arrived
      isParamStreaming = !functionInfo.isComplete;
    } else {
      // For XML: check if parameter closing tag exists
      isParamStreaming =
        !rawContent.includes(`</parameter>`) ||
        rawContent.indexOf('</parameter>', rawContent.indexOf(`<parameter name="${paramName}"`)) === -1;
    }

    const paramId = `${blockId}-${paramName}`;
    PerformanceUtils.batchStreamingUpdate(paramId, () => {
      createOrUpdateParamElement(paramsContainer!, paramName, extractedValue, blockId, isNewRender, isParamStreaming);
    });
  });

  // Handle completion and auto-execution
  let completeParameters: Record<string, any> | null = null;
  if (functionInfo.isComplete) {
    if (isJSONFormat) {
      completeParameters = extractJSONParameters(rawContent);
    } else {
      completeParameters = extractFunctionParameters(rawContent);
    }

    // Auto-collapse if the block was auto-expanded and is now complete
    if (blockDiv.classList.contains('auto-expanded')) {
      AutoExpandUtils.scheduleAutoCollapse(blockDiv, 1500);
    }
  }

  let contentSignature: string | null = null;
  if (functionInfo.isComplete && completeParameters) {
    contentSignature = generateContentSignature(functionName, completeParameters);
  }

  // Replace original element on new render
  if (isNewRender) {
    if (block.parentNode) {
      block.parentNode.insertBefore(blockDiv, block);
      blockDiv._mcpSource = block;
      telemetry('card');
      block.style.display = 'none';
    } else {
      if (CONFIG.debug) logger.warn('Function call block has no parent element, cannot insert rendered block');
      return false;
    }
  }

  // Create button container
  let buttonContainer = cachedElements.buttonContainer;
  if (!buttonContainer) {
    buttonContainer = DOMUtils.createElement<HTMLDivElement>('div', 'function-buttons');
    // Run sits in the header row; clicks there must not toggle the card open.
    buttonContainer.onclick = e => e.stopPropagation();
    const headerRight = blockDiv.querySelector('.function-name-right');
    if (headerRight) headerRight.insertBefore(buttonContainer, headerRight.querySelector('.expand-button'));
    else blockDiv.appendChild(buttonContainer);

    cachedElements.buttonContainer = buttonContainer;
    elementQueryCache.set(blockDiv, { ...cachedElements, lastCacheTime: Date.now() });
  }

  // Add buttons for complete functions
  if (functionInfo.isComplete) {
    if (!blockDiv.querySelector('.raw-toggle')) {
      addRawXmlToggle(expandableContent ?? buttonContainer!, rawContent);
    }

    if (!blockDiv.querySelector('.execute-button')) {
      if (!completeParameters) {
        if (isJSONFormat) {
          completeParameters = extractJSONParameters(rawContent);
        } else {
          completeParameters = extractFunctionParameters(rawContent);
        }
      }
      addExecuteButton(buttonContainer!, rawContent);

      // Setup auto-execution
      if (contentSignature && !executionTracker.isFunctionExecuted(callId, contentSignature, functionName)) {
        if (!mayAutoRun(functionName, block)) {
          logger.debug(`Auto-execution disabled by user settings for block ${blockId} (${functionName})`);
          return true;
        }

        if (executionTracker.isBlockExecuted(blockId) === true) {
          logger.debug(`Auto-execution skipped: Block ${blockId} (${functionName}) has already been processed`);
          return true;
        }

        executionTracker.markFunctionExecuted(callId, contentSignature, functionName);
        executionTracker.markBlockExecuted(blockId);

        logger.debug(`Setting up auto-execution for block ${blockId} (${functionName})`);

        const functionDetails = {
          functionName,
          callId,
          contentSignature,
          params: completeParameters || {},
        };

        AutoExecutionUtils.setupOptimizedAutoExecution(blockId, functionDetails);
      }
    }
  }

  return true;
};

/**
 * Create or update a parameter element in the function block
 */
export const createOrUpdateParamElement = (
  container: HTMLDivElement,
  name: string,
  value: any,
  blockId: string,
  isNewRender: boolean,
  isStreaming: boolean = false,
): void => {
  const paramId = `${blockId}-${name}`;
  const paramElementCache = elementQueryCache.get(container) || { lastCacheTime: Date.now() };
  const paramCache = paramElementCache as any;

  let paramNameElement = paramCache[`name-${paramId}`] as HTMLDivElement | undefined;
  let paramValueElement = paramCache[`value-${paramId}`] as HTMLDivElement | undefined;

  // Query DOM if not in cache
  if (!paramNameElement || !paramValueElement) {
    paramNameElement =
      paramNameElement ||
      container.querySelector<HTMLDivElement>(`.param-name[data-param-id="${paramId}"]`) ||
      document.querySelector<HTMLDivElement>(`.param-name[data-param-id="${paramId}"]`) ||
      undefined;
    paramValueElement =
      paramValueElement ||
      container.querySelector<HTMLDivElement>(`.param-value[data-param-id="${paramId}"]`) ||
      document.querySelector<HTMLDivElement>(`.param-value[data-param-id="${paramId}"]`) ||
      undefined;

    if (paramNameElement) paramCache[`name-${paramId}`] = paramNameElement;
    if (paramValueElement) paramCache[`value-${paramId}`] = paramValueElement;
    elementQueryCache.set(container, paramCache);
  }

  // Create elements if they don't exist
  if (!paramNameElement) {
    paramNameElement = ParamElementUtils.createParamName(name, paramId);
    container.appendChild(paramNameElement);
    paramCache[`name-${paramId}`] = paramNameElement;
    elementQueryCache.set(container, paramCache);
  }

  if (!paramValueElement) {
    paramValueElement = ParamElementUtils.createParamValue(paramId, name);
    container.appendChild(paramValueElement);
    paramCache[`value-${paramId}`] = paramValueElement;
    elementQueryCache.set(container, paramCache);
  }

  // Update content if changed
  const displayValue = typeof value === 'object' ? JSON.stringify(value, null, 2) : String(value);
  const currentValue = paramValueElement.getAttribute('data-current-value');

  if (currentValue === displayValue && !isStreaming) {
    return;
  }

  paramValueElement.setAttribute('data-current-value', displayValue);

  // Handle streaming vs static content
  if (isStreaming || paramValueElement.hasAttribute('data-streaming')) {
    let preElement = paramValueElement.querySelector('pre') as HTMLPreElement;
    let contentWrapper = paramValueElement.querySelector('.content-wrapper') as HTMLDivElement;

    if (!preElement || !contentWrapper) {
      const elements = ParamElementUtils.createStreamingContent(paramValueElement);
      preElement = elements.preElement;
      contentWrapper = elements.contentWrapper;
    }

    // The outer batchStreamingUpdate already coalesces at ~60fps; write synchronously
    // instead of deferring through another rAF (which added ~1 frame + risked interleaving).
    ParamElementUtils.updateContent(preElement, displayValue, isStreaming);
    if (isStreaming) {
      ScrollUtils.performStreamingScroll(paramValueElement);
    }
  } else {
    if (paramValueElement.textContent !== displayValue) {
      paramValueElement.textContent = displayValue;
    }
  }

  paramValueElement.setAttribute('data-param-value', JSON.stringify(value));
  ParamElementUtils.handleStreamingState(paramNameElement, paramValueElement, paramId, isStreaming);
  
  // Handle auto-expansion for streaming content
  if (isStreaming) {
    const blockDiv = container.closest('.function-block') as HTMLDivElement;
    if (blockDiv && !blockDiv.classList.contains('expanded')) {
      AutoExpandUtils.expandBlock(blockDiv, true);
    }
  }
};

// Performance: Cleanup functions for memory management
export const performanceCleanup = {
  clearAllCaches: (): void => {
    renderedFunctionBlocks.clear();
    pendingDOMUpdates.clear();
    activeTimeouts.forEach(timeoutId => clearTimeout(timeoutId));
    activeTimeouts.clear();
  },

  clearBlockCache: (blockId: string): void => {
    renderedFunctionBlocks.delete(blockId);
    pendingDOMUpdates.delete(blockId);

    const timeoutKeysToClean = Array.from(activeTimeouts.keys()).filter(key => key.includes(blockId));
    timeoutKeysToClean.forEach(key => {
      const timeoutId = activeTimeouts.get(key);
      if (timeoutId) {
        clearTimeout(timeoutId);
        activeTimeouts.delete(key);
      }
    });
  },

  getCacheStats: () => ({
    contentParsingCacheSize: 'WeakMap (size not available - auto-managed)',
    elementQueryCacheSize: 'WeakMap (size not available - auto-managed)',
    renderedFunctionBlocksSize: renderedFunctionBlocks.size,
    pendingDOMUpdatesSize: pendingDOMUpdates.size,
    activeTimeoutsSize: activeTimeouts.size,
  }),
};

// Performance: Export utilities for external monitoring
export const performanceUtils = {
  generateContentHash: CacheUtils.generateContentHash,
  parseContentEfficiently: CacheUtils.parseContentEfficiently,
  batchDOMOperation: PerformanceUtils.batchDOMOperation,
  getCachedElements: CacheUtils.getCachedElements,
  cleanupTimeout: PerformanceUtils.cleanupTimeout,
  setManagedTimeout: PerformanceUtils.setManagedTimeout,
  REGEX_CACHE,
};

// Cleanup on page unload to prevent memory leaks
if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', () => {
    performanceCleanup.clearAllCaches();
  });
}
