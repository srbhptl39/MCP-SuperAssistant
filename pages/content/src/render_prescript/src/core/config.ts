import type { FunctionCallRendererConfig } from './types';

/**
 * Default configuration for the function call renderer
 */
export const DEFAULT_CONFIG: FunctionCallRendererConfig = {
  knownLanguages: [
    'xml',
    'html',
    'python',
    'javascript',
    'js',
    'ruby',
    'bash',
    'shell',
    'css',
    'json',
    'java',
    'c',
    'cpp',
    'csharp',
    'php',
    'typescript',
    'ts',
    'go',
    'rust',
    'swift',
    'kotlin',
    'sql',
  ],
  handleLanguageTags: true,
  maxLinesAfterLangTag: 3,
  targetSelectors: ['pre', 'code'],
  enableDirectMonitoring: true,
  streamingContainerSelectors: ['.pre', '.code'],
  function_result_selector: [], // Empty by default, will be populated by website-specific configs
  // streamingContainerSelectors: ['.message-content', '.chat-message', '.message-body', '.message'],
  updateThrottle: 25,
  streamingMonitoringInterval: 100,
  largeContentThreshold: Number.MAX_SAFE_INTEGER,
  progressiveUpdateInterval: 250,
  maxContentPreviewLength: Number.MAX_SAFE_INTEGER,
  usePositionFixed: false,
  stabilizeTimeout: 500,
  debug: true,
  // Theme detection
  useHostTheme: true,
  // Stalled stream detection - defaults
  enableStalledStreamDetection: true,
  stalledStreamTimeout: 3000, // 3 seconds before marking a stream as stalled
  stalledStreamCheckInterval: 1000, // Check every 1 second
  // CodeMirror content extraction
  useCodeMirrorExtraction: false, // Default to false, enabled for specific sites
};

/**
 * Website-specific configuration overrides
 * Each entry contains a URL pattern to match and configuration overrides
 */
export const WEBSITE_CONFIGS: Array<{
  urlPattern: string | RegExp;
  config: Partial<FunctionCallRendererConfig>;
}> = [
    {
      // AI Studio specific configuration
      urlPattern: 'aistudio',
      config: {
        targetSelectors: ['pre'],
        streamingContainerSelectors: ['.pre'],
        // <ms-prompt-chunk _ngcontent-ng-c1514118342="" _nghost-ng-c66683564="" class="text-chunk ng-star-inserted" id="68420A4A-417F-4A01-8BF8-EF77DFEC7182">
        // <div _ngcontent-ng-c1514118342="" msheightchanged="" class="turn-content">
        // <div _ngcontent-ng-c1514118342="" class="virtual-scroll-container user-prompt-container" data-turn-role="User">
        // <ms-text-chunk _ngcontent-ng-c66683564="" _nghost-ng-c3631226313="" class="ng-star-inserted">
        // Scoped to the user turn: bare 'ms-text-chunk' also matches assistant chunks.
        function_result_selector: ['[data-turn-role="User"] ms-text-chunk'],
      },
    },
    {
      urlPattern: 'perplexity',
      config: {
        targetSelectors: ['pre'],
        streamingContainerSelectors: ['.pre'],
        function_result_selector: ['[data-message-bubble="right"]', 'div.group\\/query', '.group\\/query', 'div[class*="group/query"]'],
      },
    },
    {
      urlPattern: 'gemini',
      config: {
        // targetSelectors: ['code-block'],
        // streamingContainerSelectors: ['.code-block'],
        targetSelectors: ['pre'],
        streamingContainerSelectors: ['pre'],
        function_result_selector: ['div.query-content'],
      },
    },
    {
      urlPattern: 'grok.com',
      config: {
        targetSelectors: ['code'],
        streamingContainerSelectors: ['code'],
        // Do not target the React-managed user bubble (data-testid=user-message): replacing its children
        // blanks the transcript on route change. Auto-run is still blocked via USER_MESSAGE_SELECTOR.
        function_result_selector: ['div.relative.items-end'],
      },
    },
    {
      // Grok on X (x.com/i/grok); the grok.com pattern does not match x.com URLs.
      urlPattern: 'x.com/i/grok',
      config: {
        targetSelectors: ['pre'],
        streamingContainerSelectors: ['pre'],
        // Same React-bubble risk as grok.com; user-message calls are still kept from auto-running.
        function_result_selector: [],
      },
    },
    {
      urlPattern: 'openrouter.ai',
      config: {
        targetSelectors: ['pre'],
        streamingContainerSelectors: ['pre'],
        // <div data-testid="user-message" class="group my-2 flex w-full flex-col gap-2 md:my-0 slide-in-from-right-12 justify-end items-end">
        // <div class="relative group/text-item grid w-full ph-no-capture justify-items-end" data-dd-privacy="hidden"><div class="py-3 px-4 font-normal relative transition-colors border rounded-lg border-transparent rounded-tr-none bg-[var(--bubble-color,#3b82f6)] text-[var(--bubble-text-color,#ffffff)] col-start-1 row-start-1"><div class="min-w-0 w-full [&amp;&gt;ol]:mb-4 [&amp;&gt;ul]:mb-4 [&amp;&gt;*:last-child]:mb-0 [&amp;_li&gt;p]:mb-0">

        function_result_selector: [
          // 'div.min-w-0.w-full.overflow-hidden',
          // 'div.group.my-2.flex.w-full.flex-col.gap-2.md:my-0.slide-in-from-right-12.justify-end.items-end',
          'div[data-testid="user-message"]',
          // 'div.relative.group/text-item.grid.w-full.ph-no-capture.justify-items-end[data-dd-privacy="hidden"]'
          // 'div.flex.max-w-full.flex-col.relative.overflow-auto.gap-1.items-end',
          // 'div.flex',
          // 'div.flex.items-end',
        ],
      },
    },
    {
      urlPattern: 'chatgpt.com',
      config: {
        // Nov 2026 UI renders code blocks as div[data-code-block] (no <pre>) and marks turns with
        // data-content-search-unit-key="…:user|:assistant" instead of data-message-author-role.
        targetSelectors: ['pre', 'div[data-code-block="true"]'],
        streamingContainerSelectors: ['pre', 'div[data-code-block="true"]'],
        function_result_selector: ['div[data-message-author-role="user"]', '[data-content-search-unit-key$=":user"]', '[data-message-role="user"]'],
      },
    },
    {
      urlPattern: 'chat.openai.com',
      config: {
        // Nov 2026 UI renders code blocks as div[data-code-block] (no <pre>) and marks turns with
        // data-content-search-unit-key="…:user|:assistant" instead of data-message-author-role.
        targetSelectors: ['pre', 'div[data-code-block="true"]'],
        streamingContainerSelectors: ['pre', 'div[data-code-block="true"]'],
        function_result_selector: ['div[data-message-author-role="user"]', '[data-content-search-unit-key$=":user"]', '[data-message-role="user"]'],
      },
    },
    {
      urlPattern: 'kagi.com',
      config: {
        targetSelectors: ['.content pre', '.codehilite', 'pre'],
        streamingContainerSelectors: ['pre', '.content'],
        function_result_selector: ['div[data-author="user"]'],
      },
    },
    {
      urlPattern: 'chat.deepseek.com',
      config: {
        targetSelectors: ['pre', 'code'],
        streamingContainerSelectors: ['pre', 'code'],
        function_result_selector: ['div._9663006'],
      },
    },
    {
      urlPattern: 't3.chat',
      config: {
        targetSelectors: ['pre'],
        streamingContainerSelectors: ['pre'],
        function_result_selector: ['div[aria-label="Your message"]'],
      },
    },
    {
      urlPattern: 'chat.mistral.ai',
      config: {
        targetSelectors: ['pre'],
        streamingContainerSelectors: ['pre'],
        function_result_selector: ['div[data-message-part-type="answer"]', '.select-text'],
      },
    },
    {
      urlPattern: 'github.com/copilot',
      config: {
        targetSelectors: ['pre'],
        streamingContainerSelectors: ['pre'],
        function_result_selector: ['div[class*="UserMessage"]'],
      },
    },
    {
      urlPattern: /kimi\.(com|ai)/,
      config: {
        targetSelectors: ['pre'],
        streamingContainerSelectors: ['pre'],
        function_result_selector: ['div[class*="user-content"]'],
      },
    },
    {
      urlPattern: 'chat.z.ai',
      config: {
        // targetSelectors: ['pre[id^="cm-hidden-pre-"]'],
        // streamingContainerSelectors: ['pre[id^="cm-hidden-pre-"]'],
        targetSelectors: ['pre'],
        streamingContainerSelectors: ['pre'],
        function_result_selector: ['div.chat-user'],
        useCodeMirrorExtraction: true
      },
    },
    {
      urlPattern: 'chat.qwen.ai',
      config: {
        // Prioritize hidden pre elements from codemirror-accessor (clean content)
        targetSelectors: ['pre[id^="cm-hidden-pre-"]', 'pre[data-cm-source]', 'pre', 'code'],
        streamingContainerSelectors: ['pre', 'code'],
        function_result_selector: ['.user-message-text-content', 'div.user-message-content'],
        useCodeMirrorExtraction: true
      },
    },
    // Add more website-specific configurations as needed
    // Example:
    // {
    //   urlPattern: 'example.com',
    //   config: {
    //     targetSelectors: ['.custom-selector'],
    //     streamingContainerSelectors: ['.custom-container']
    //   }
    // }
  ];

/**
 * Gets the appropriate configuration based on the current URL
 * @returns The merged configuration with website-specific overrides applied if applicable
 */
export function getConfig(): FunctionCallRendererConfig {
  const currentUrl = window.location.href;
  let config = { ...DEFAULT_CONFIG };

  // Check if any website-specific config applies
  for (const siteConfig of WEBSITE_CONFIGS) {
    const { urlPattern, config: overrides } = siteConfig;

    // Check if URL matches the pattern
    const matches = typeof urlPattern === 'string' ? currentUrl.includes(urlPattern) : urlPattern.test(currentUrl);

    if (matches) {
      // Apply overrides to the default config
      config = { ...config, ...overrides };
      break; // Use first matching config
    }
  }

  return config;
}

/**
 * The active configuration - use this as the main config export
 */
export const CONFIG = getConfig();

// Re-export the config interface and utility functions
export type { FunctionCallRendererConfig };
