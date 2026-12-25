import type React from 'react';
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
// import { generateInstructions } from './instructionGenerator';
import { generateInstructionsJson } from './instructionGeneratorJson';
import { generateInstructionsCompact } from './instructionGeneratorCompact';
import { useUserPreferences, useToolEnablement, useMCPState, useConnectionStatus } from '../../../hooks';
import { shouldAutoInsert, insertedThisVisit, markInserted } from '../../../core/auto-instructions';
import { telemetry } from '../../../utils/telemetry';
import { useToolStore } from '../../../stores/tool.store';
import { useBrowserStore, hasBrowserAccess, watchBrowser } from '../../../stores/browser.store';
import { runnableTools } from '../../../core/status';
import { cn } from '@src/lib/utils';
import { logMessage } from '@src/utils/helpers';
import { createLogger } from '@extension/shared/lib/logger';

// Create a global shared state for instructions

const logger = createLogger('InstructionManager');

export const instructionsState = {
  instructions: '',
  hasTools: false, // false while the text is the "no tools" placeholder
  updating: false, // Flag to prevent circular updates
  setInstructions: (newInstructions: string) => {
    // Don't update if the value hasn't changed
    if (instructionsState.instructions === newInstructions) {
      return;
    }

    // Prevent recursive updates
    if (instructionsState.updating) {
      logger.warn('[InstructionsState] Prevented recursive update');
      return;
    }

    // Set flag to prevent circular updates
    instructionsState.updating = true;
    instructionsState.instructions = newInstructions;

    logger.debug(`Broadcasting instruction update to ${instructionsState.listeners.length} listeners`);

    // Call all registered listeners when instructions change
    try {
      instructionsState.listeners.forEach((listener, index) => {
        try {
          listener(newInstructions);
        } catch (error) {
          logger.error(`Error in listener ${index}:`, error);
        }
      });
    } finally {
      // Reset flag immediately after all listeners have been called
      instructionsState.updating = false;
    }
  },
  listeners: [] as ((instructions: string) => void)[],
  subscribe: (listener: (instructions: string) => void) => {
    instructionsState.listeners.push(listener);
    logger.debug(`Listener subscribed (total: ${instructionsState.listeners.length})`);
    // Return unsubscribe function
    return () => {
      const index = instructionsState.listeners.indexOf(listener);
      if (index !== -1) {
        instructionsState.listeners.splice(index, 1);
        logger.debug(`Listener unsubscribed (total: ${instructionsState.listeners.length})`);
      }
    };
  },
};

interface InstructionManagerProps {
  adapter: any;
  tools: Array<{ name: string; schema: string; description: string }>;
}

// Button component for consistent styling
interface ActionButtonProps {
  onClick: () => void;
  disabled?: boolean;
  loading?: boolean;
  success?: boolean;
  color: 'blue' | 'green' | 'red' | 'amber' | 'purple' | 'slate';
  label: string;
}

const ActionButton: React.FC<ActionButtonProps> = ({ onClick, disabled, loading, success, color, label }) => {
  // Single accent: primary (indigo) for Save, neutral for everything else.
  const isPrimary = color === 'green';
  const activeStyles = isPrimary
    ? 'bg-indigo-600 hover:bg-indigo-700 text-white dark:bg-indigo-500 dark:hover:bg-indigo-600'
    : 'border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800';
  const disabledStyles = 'bg-slate-200 dark:bg-slate-700 text-slate-400 dark:text-slate-500 cursor-not-allowed';

  return (
    <button
      onClick={onClick}
      disabled={disabled || loading}
      className={cn(
        'h-7 px-2.5 text-xs font-medium rounded-md min-w-[64px] text-center transition-colors duration-150',
        disabled || loading ? disabledStyles : activeStyles,
      )}>
      {loading ? `${label}...` : success ? `${label} ✓` : label}
    </button>
  );
};

const InstructionManager: React.FC<InstructionManagerProps> = ({ adapter, tools: allTools }) => {
  // Use Zustand hooks for user preferences and tool enablement
  const { preferences, updatePreferences } = useUserPreferences();
  const { enabledTools: enabledToolsSet, isToolEnabled } = useToolEnablement();

  const [instructions, setInstructions] = useState('');
  const [isEditing, setIsEditing] = useState(false);
  const [isInserting, setIsInserting] = useState(false);
  const [isAttaching, setIsAttaching] = useState(false);
  const [isCopying, setIsCopying] = useState(false);
  const [copySuccess, setCopySuccess] = useState(false);
  const [insertSuccess, setInsertSuccess] = useState(false);
  const [attachSuccess, setAttachSuccess] = useState(false);

  // Custom instructions state - get from preferences
  const [customInstructions, setCustomInstructions] = useState(preferences.customInstructions || '');
  const [customInstructionsEnabled, setCustomInstructionsEnabled] = useState(preferences.customInstructionsEnabled || false);
  const [isEditingCustom, setIsEditingCustom] = useState(false);

  // Only tools that can run now are described to the AI.
  const access = useBrowserStore(s => s.access);
  const computerEverConnected = useBrowserStore(s => s.computerEverConnected);
  const { isConnected } = useConnectionStatus();
  const tools = useMemo(
    () => runnableTools(allTools, { browserAccess: hasBrowserAccess(access), connected: isConnected }),
    [allTools, access, isConnected],
  );
  useEffect(watchBrowser, []);

  // Memoize tools to prevent unnecessary regeneration - use deep comparison of tool data
  const toolsSignature = useMemo(() => {
    return tools.map(tool => `${tool.name}:${tool.description || ''}`).sort().join('|');
  }, [tools]);

  // Memoize enabled tools signature to track changes in tool enablement
  const enabledToolsSignature = useMemo(() => {
    const enabledToolNames = tools
      .filter(tool => isToolEnabled(tool.name))
      .map(tool => tool.name)
      .sort()
      .join('|');
    return enabledToolNames;
  }, [tools, isToolEnabled, enabledToolsSet]);

  // Filter tools to only include enabled ones for instruction generation
  const enabledTools = useMemo(() => {
    return tools.filter(tool => isToolEnabled(tool.name));
  }, [tools, isToolEnabled, enabledToolsSet]);

  // Memoize custom instructions key to prevent unnecessary updates
  const customInstructionsKey = useMemo(() => {
    return `${customInstructionsEnabled}:${customInstructions}`;
  }, [customInstructions, customInstructionsEnabled]);

  // Update local state when preferences change
  useEffect(() => {
    setCustomInstructions(preferences.customInstructions || '');
    setCustomInstructionsEnabled(preferences.customInstructionsEnabled || false);
  }, [preferences]);

  // Generate instructions with custom instructions - memoized to prevent excessive calls
  const generateCurrentInstructions = useCallback(() => {
    // return generateInstructions(enabledTools, customInstructions, customInstructionsEnabled);

    // if (adapter.name === 'OpenRouterAdapter') {
    //   return generateInstructions(enabledTools, customInstructions, customInstructionsEnabled);
    // }

    return preferences.promptMode === 'full'
      ? generateInstructionsJson(enabledTools, customInstructions, customInstructionsEnabled)
      : generateInstructionsCompact(enabledTools, customInstructions, customInstructionsEnabled);
  }, [enabledTools, customInstructions, customInstructionsEnabled, preferences.promptMode]);

  // Memoize the actual current instructions to prevent unnecessary re-calculations
  const currentInstructions = useMemo(() => {
    return generateCurrentInstructions();
  }, [generateCurrentInstructions]);

  // Update instructions when tools or tool enablement changes or custom instructions change
  useEffect(() => {
    // Also runs with zero tools so the popover gets the "No tools available" text instead of loading forever
    logMessage(`[InstructionManager] Regenerating instructions based on ${enabledTools.length}/${tools.length} enabled tools`);
    setInstructions(currentInstructions);
    instructionsState.hasTools = enabledTools.length > 0;
    // Force update global state to ensure sync
    instructionsState.setInstructions(currentInstructions);

    return () => {
      logMessage('[InstructionManager] Cleaning up instruction generator effect');
    };
  }, [toolsSignature, enabledToolsSignature, customInstructionsKey, currentInstructions, enabledTools.length, tools.length]);

  // Force instruction regeneration and global sync when enablement changes
  const forceInstructionUpdate = useCallback(() => {
    if (tools.length > 0) {
      const newInstructions = generateCurrentInstructions();
      logMessage(`[InstructionManager] Force updating instructions based on ${enabledTools.length}/${tools.length} enabled tools`);
      setInstructions(newInstructions);
      // Force global state update
      instructionsState.setInstructions(newInstructions);
    }
  }, [tools.length, generateCurrentInstructions, enabledTools.length]);

  // Watch for changes in enabled tools count and force update when it changes
  const [previousEnabledCount, setPreviousEnabledCount] = useState(enabledTools.length);
  useEffect(() => {
    if (previousEnabledCount !== enabledTools.length) {
      setPreviousEnabledCount(enabledTools.length);
      // Small delay to ensure store updates have propagated
      setTimeout(() => {
        forceInstructionUpdate();
      }, 50);
    }
  }, [enabledTools.length, previousEnabledCount, forceInstructionUpdate]);

  // Debug effect to monitor instruction changes
  useEffect(() => {
    logMessage(`[InstructionManager] Instructions updated (${instructions.length} chars)`);
  }, [instructions]);

  // Enhanced tool enablement change detection using a simpler approach
  useEffect(() => {
    let timeoutId: NodeJS.Timeout;
    
    // Create a function to check for changes and update instructions
    const checkAndUpdateInstructions = () => {
      if (allTools.length > 0) {
        const newInstructions = generateCurrentInstructions();
        if (newInstructions !== instructions) {
          logMessage('[InstructionManager] Detected tool enablement change, updating instructions');
          setInstructions(newInstructions);
          instructionsState.setInstructions(newInstructions);
        }
      }
    };

    // Set up a periodic check (every 500ms) to catch any missed updates
    timeoutId = setInterval(checkAndUpdateInstructions, 500);

    return () => {
      clearInterval(timeoutId);
    };
  }, [allTools.length, generateCurrentInstructions, instructions]);

  // Update global state when local state changes - separate effect for reliability
  useEffect(() => {
    // Don't update if we're in the middle of a global state update
    if (instructionsState.updating) {
      return;
    }

    // Always update global state when local instructions change (unless it's from global state update)
    if (instructionsState.instructions !== instructions && instructions) {
      logMessage('[InstructionManager] Updating global state with new instructions');
      instructionsState.setInstructions(instructions);
    }
  }, [instructions]);

  // Update local state when global state changes (sync with MCPPopover)
  useEffect(() => {
    const unsubscribe = instructionsState.subscribe(newInstructions => {
      // Only update local state if it's different from current instructions
      if (newInstructions !== instructions) {
        logMessage('[InstructionManager] Syncing instructions from global state');
        setInstructions(newInstructions);
      }
    });

    return unsubscribe;
  }, []); // Empty dependency array to avoid recreating subscription

  const handleInsertInChat = useCallback(async () => {
    if (!instructions) return;

    setIsInserting(true);
    setInsertSuccess(false);
    try {
      logMessage('Inserting instructions into chat');
      adapter.insertTextIntoInput(instructions);
      setInsertSuccess(true);
      setTimeout(() => setInsertSuccess(false), 2000);
    } catch (error) {
      logger.error('Error inserting instructions:', error);
    } finally {
      setIsInserting(false);
    }
  }, [adapter, instructions]);

  // Auto-insert: put the instructions into an empty chat box in a new chat, once per visit to that page.
  const { mcpEnabled } = useMCPState();
  const autoInsertOn = preferences.autoInsertInstructions ?? true;
  const mountedAt = useRef(Date.now());
  useEffect(() => {
    if (!autoInsertOn || !mcpEnabled || enabledTools.length === 0) return undefined;
    const isEmpty = (el: HTMLElement) =>
      (el instanceof HTMLTextAreaElement ? el.value : (el.textContent ?? '')).trim() === '';
    const check = (el: Element | null) => {
      // ponytail: any focused textarea/contenteditable counts as the chat box; check against adapter selectors if a site has others
      const box = el instanceof HTMLTextAreaElement || (el instanceof HTMLElement && el.isContentEditable) ? el : null;
      if (!box) return;
      // A computer that usually connects gets a moment to, so its tools are in the first message.
      if (!isConnected && computerEverConnected !== false && Date.now() - mountedAt.current < 4000) return;
      const go = shouldAutoInsert({
        enabled: true,
        ready: true,
        pathname: location.pathname,
        inputEmpty: isEmpty(box),
        insertedThisVisit: insertedThisVisit(location.pathname),
      });
      if (!go) return;
      markInserted(location.pathname);
      logMessage('[InstructionManager] Auto-inserting instructions into a new chat');
      // Not the `instructions` state: it is one render behind and may still say "No tools available".
      adapter.insertTextIntoInput(currentInstructions);
      telemetry('instructions', { auto: true });
    };
    const onFocus = (e: FocusEvent) => check(e.target as Element);
    document.addEventListener('focusin', onFocus, true);
    // A site that keeps the same focused box across "New chat" fires no focusin.
    const timer = setInterval(() => check(document.activeElement), 1500);
    check(document.activeElement);
    return () => {
      document.removeEventListener('focusin', onFocus, true);
      clearInterval(timer);
    };
  }, [autoInsertOn, mcpEnabled, isConnected, computerEverConnected, enabledTools.length, currentInstructions, adapter]);

  const handleCopyToClipboard = useCallback(async () => {
    if (!instructions) return;

    setIsCopying(true);
    setCopySuccess(false);
    try {
      logMessage('Copying instructions to clipboard');
      await navigator.clipboard.writeText(instructions);
      setCopySuccess(true);
      setTimeout(() => setCopySuccess(false), 2000);
    } catch (error) {
      logger.error('Error copying instructions to clipboard:', error);
    } finally {
      setIsCopying(false);
    }
  }, [instructions]);

  const handleAttachAsFile = useCallback(async () => {
    if (!instructions || !adapter.supportsFileUpload()) return;

    setIsAttaching(true);
    setAttachSuccess(false);
    try {
      const isPerplexity = adapter.name === 'Perplexity';
      const isGemini = adapter.name === 'Gemini';
      const fileType = isPerplexity || isGemini ? 'text/plain' : 'text/markdown';
      const fileExtension = isPerplexity || isGemini ? '.txt' : '.md';
      const fileName = `instructions${fileExtension}`;

      logMessage(`Attaching instructions as ${fileName}`);
      const file = new File([instructions], fileName, { type: fileType });
      await adapter.attachFile(file);
      setAttachSuccess(true);
      setTimeout(() => setAttachSuccess(false), 2000);
    } catch (error) {
      logger.error('Error attaching instructions as file:', error);
    } finally {
      setIsAttaching(false);
    }
  }, [adapter, instructions]);

  const handleSave = useCallback(() => {
    setIsEditing(false);
    // Update global state
    instructionsState.setInstructions(instructions);
  }, [instructions]);

  const handleCancel = useCallback(() => {
    const originalInstructions = generateCurrentInstructions();
    setInstructions(originalInstructions);
    // Update global state
    instructionsState.setInstructions(originalInstructions);
    setIsEditing(false);
  }, [generateCurrentInstructions]);

  // Custom instructions handlers
  const handleCustomInstructionsToggle = useCallback(async (enabled: boolean) => {
    setCustomInstructionsEnabled(enabled);
    try {
      updatePreferences({ customInstructionsEnabled: enabled });
      logMessage(`Custom instructions ${enabled ? 'enabled' : 'disabled'}`);
    } catch (error) {
      logMessage(`Error saving custom instructions toggle: ${error}`);
    }
  }, [updatePreferences]);

  const handleCustomInstructionsSave = useCallback(async () => {
    setIsEditingCustom(false);
    try {
      updatePreferences({ customInstructions });
      logMessage('Custom instructions saved');
    } catch (error) {
      logMessage(`Error saving custom instructions: ${error}`);
    }
  }, [customInstructions, updatePreferences]);

  const handleCustomInstructionsCancel = useCallback(() => {
    setCustomInstructions(preferences.customInstructions || '');
    setIsEditingCustom(false);
  }, [preferences]);

  return (
    <div className="space-y-3 pt-1">
      {/* Custom Instructions Panel */}
      <div className="rounded-lg bg-white dark:bg-slate-900 shadow-sm border border-slate-200 dark:border-slate-800 sidebar-card">
        <div className="px-3 py-2 border-b border-slate-200 dark:border-slate-800 flex justify-between items-center">
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium text-slate-700 dark:text-slate-300">Custom Instructions</span>
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={customInstructionsEnabled}
                onChange={e => handleCustomInstructionsToggle(e.target.checked)}
                className="h-4 w-4 rounded accent-indigo-600"
              />
              <span className="text-xs text-slate-500 dark:text-slate-400">Enable</span>
            </label>
          </div>
          <div className="flex items-center gap-1.5">
            {isEditingCustom ? (
              <>
                <ActionButton onClick={handleCustomInstructionsSave} color="green" label="Save" />
                <ActionButton onClick={handleCustomInstructionsCancel} color="red" label="Cancel" />
              </>
            ) : (
              <ActionButton
                onClick={() => setIsEditingCustom(true)}
                color="blue"
                label="Edit"
                disabled={!customInstructionsEnabled}
              />
            )}
          </div>
        </div>

        <div className="p-3 bg-white dark:bg-slate-900">
          {isEditingCustom ? (
            <textarea
              value={customInstructions}
              onChange={e => setCustomInstructions(e.target.value)}
              placeholder="Enter your custom instructions here..."
              className="w-full h-32 p-2 text-sm border border-slate-300 dark:border-slate-700 rounded-md focus:outline-none focus:ring-1 focus:ring-indigo-500 focus:border-indigo-500 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-200"
            />
          ) : (
            <div className="max-h-32 overflow-y-auto scrollbar-thin scrollbar-thumb-slate-300 dark:scrollbar-thumb-slate-600 scrollbar-track-transparent">
              {customInstructionsEnabled && customInstructions ? (
                <pre className="text-[11px] font-mono bg-slate-50 dark:bg-slate-800 p-3 rounded-md overflow-x-auto text-slate-700 dark:text-slate-300 whitespace-pre-wrap">
                  {customInstructions}
                </pre>
              ) : (
                <div className="text-xs text-slate-500 dark:text-slate-400 italic p-3">
                  {customInstructionsEnabled ? 'No custom instructions set' : 'Custom instructions disabled'}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Main Instructions Panel */}
      <div className="rounded-lg bg-white dark:bg-slate-900 shadow-sm border border-slate-200 dark:border-slate-800 sidebar-card">
        <div className="px-3 py-2 border-b border-slate-200 dark:border-slate-800 flex justify-between items-center">
          <span className="text-sm font-medium text-slate-700 dark:text-slate-300">Instructions</span>
          <div className="flex items-center gap-1.5">
            {isEditing ? (
              <>
                <ActionButton onClick={handleSave} color="green" label="Save" />
                <ActionButton onClick={handleCancel} color="red" label="Cancel" />
              </>
            ) : (
              <>
                <ActionButton onClick={() => setIsEditing(true)} color="blue" label="Edit" />
                {/* <ActionButton 
                  onClick={handleCopyToClipboard} 
                  loading={isCopying}
                  success={copySuccess}
                  color="amber" 
                  label="Copy" 
                />
                <ActionButton 
                  onClick={handleInsertInChat} 
                  loading={isInserting}
                  success={insertSuccess}
                  color="green" 
                  label="Insert" 
                />
                <ActionButton 
                  onClick={handleAttachAsFile} 
                  loading={isAttaching}
                  success={attachSuccess}
                  disabled={!adapter.supportsFileUpload()} 
                  color="purple" 
                  label="Attach" 
                /> */}
              </>
            )}
          </div>
        </div>

        <div className="p-3 bg-white dark:bg-slate-900">
          {isEditing ? (
            <textarea
              value={instructions}
              onChange={e => setInstructions(e.target.value)}
              className="w-full h-64 p-2 text-sm font-mono border border-slate-300 dark:border-slate-700 rounded-md focus:outline-none focus:ring-1 focus:ring-indigo-500 focus:border-indigo-500 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-200"
            />
          ) : (
            <div className="max-h-64 overflow-y-auto scrollbar-thin scrollbar-thumb-slate-300 dark:scrollbar-thumb-slate-600 scrollbar-track-transparent">
              <pre className="text-[11px] font-mono bg-slate-50 dark:bg-slate-800 p-3 rounded-md overflow-x-auto text-slate-700 dark:text-slate-300 whitespace-pre-wrap">
                {instructions}
              </pre>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default InstructionManager;
