import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useCurrentAdapter } from '@src/hooks/useAdapter';
import { useTheme, useSidebarState, useUserPreferences, useConnectionStatus } from '@src/hooks';
import { useUIStore } from '@src/stores/ui.store';
import { useBrowserStore, watchBrowser } from '@src/stores/browser.store';
import { STATUS_DOT } from '@src/core/status';
import Home, { useOverallStatus } from './Home';
import ServerStatus from './ServerStatus/ServerStatus';
import ConsentBanner from './ConsentBanner';
import AvailableTools from './AvailableTools/AvailableTools';
import InstructionManager from './Instructions/InstructionManager';
import Settings from './Settings/Settings';
import { useMcpCommunication } from '@src/hooks/useMcpCommunication';
import { logMessage } from '@src/utils/helpers';
import { telemetry } from '@src/utils/telemetry';
import { eventBus } from '@src/events/event-bus';
import { Typography, ResizeHandle, Icon, Button } from './ui';
import { cn } from '@src/lib/utils';
import type { UserPreferences } from '@src/types/stores';
import { createLogger } from '@extension/shared/lib/logger';
// Debug helper function to check if activeSidebarManager is available

const logger = createLogger('Sidebar');

let sidebarSeen = false;

const checkActiveSidebarManager = (): boolean => {
  const available = !!(window as any).activeSidebarManager;
  logMessage(`[Sidebar] checkActiveSidebarManager: ${available}`);
  return available;
};

// Define Theme type
type Theme = 'light' | 'dark' | 'system';
const THEME_CYCLE: Theme[] = ['light', 'dark', 'system']; // Define the cycle order

// Define a constant for minimized width (should match BaseSidebarManager and CSS logic)
const SIDEBAR_MINIMIZED_WIDTH = 56;
const SIDEBAR_DEFAULT_WIDTH = 320;

interface SidebarProps {
  initialPreferences?: UserPreferences | null;
}

const Sidebar: React.FC<SidebarProps> = ({ initialPreferences }) => {
  // Add unique ID to track component instances
  const componentId = useRef(`sidebar-${Date.now()}-${Math.random().toString(36).substring(2, 11)}`);
  logMessage(
    `[Sidebar] Component initializing with preferences: ${initialPreferences ? 'loaded' : 'null'} (ID: ${componentId.current})`,
  );

  const currentAdapter = useCurrentAdapter();

  // Create a compatibility adapter for legacy components
  const adapter = useMemo(() => ({
    // Legacy methods for backward compatibility
    insertTextIntoInput: (text: string) => currentAdapter.insertText(text, { source: 'instructions' }),
    triggerSubmission: () => currentAdapter.submitForm(),
    supportsFileUpload: () => currentAdapter.hasCapability('file-attachment'),
    attachFile: (file: File) => currentAdapter.attachFile(file),
    // Pass through other properties that might be needed
    name: currentAdapter.activeAdapterName || 'Unknown',
    isReady: currentAdapter.isReady,
    status: currentAdapter.status,
    capabilities: currentAdapter.capabilities
  }), [currentAdapter]);

  // Use Zustand hooks for state management
  const { theme, setTheme } = useTheme();
  const {
    isVisible: sidebarVisible,
    isMinimized: storeSidebarMinimized,
    width: storeSidebarWidth,
    toggleSidebar,
    toggleMinimize,
    resizeSidebar,
    setSidebarVisibility
  } = useSidebarState();
  const { preferences, updatePreferences } = useUserPreferences();
  const { status: connectionStatus } = useConnectionStatus();
  useEffect(watchBrowser, []);
  const overall = useOverallStatus();
  const starterTip = useBrowserStore(s => s.starterTip);

  // Error states that could block rendering
  const [initializationError, setInitializationError] = useState<string | null>(null);
  const [extensionContextInvalid, setExtensionContextInvalid] = useState<boolean>(false);
  const [isComponentMounted, setIsComponentMounted] = useState<boolean>(false);
  const [renderKey, setRenderKey] = useState<number>(0); // Force re-render key
  const [isInitializing, setIsInitializing] = useState<boolean>(true); // Track initialization state

  // Get communication methods with guaranteed safe fallbacks and error boundaries
  let communicationMethods;
  try {
    communicationMethods = useMcpCommunication();
  } catch (error) {
    // Handle extension context invalidation gracefully
    if (error instanceof Error && error.message.includes('Extension context invalidated')) {
      logMessage('[Sidebar] Extension context invalidated during hook initialization');
      // Don't set state during render - use useEffect instead
      React.useEffect(() => {
        setExtensionContextInvalid(true);
        setInitializationError('Extension was reloaded. Please refresh the page to restore functionality.');
      }, []);
      
      // Provide fallback methods
      communicationMethods = {
        availableTools: [],
        sendMessage: async () => 'Extension context invalidated',
        refreshTools: async () => [],
        forceReconnect: async () => false,
        serverStatus: 'disconnected' as const,
        updateServerConfig: async () => false,
        getServerConfig: async () => ({ uri: '' })
      };
    } else {
      logMessage(`[Sidebar] Unexpected error in useMcpCommunication: ${error instanceof Error ? error.message : String(error)}`);
      // Provide safe fallback methods for any other error
      communicationMethods = {
        availableTools: [],
        sendMessage: async () => 'Communication error',
        refreshTools: async () => [],
        forceReconnect: async () => false,
        serverStatus: 'disconnected' as const,
        updateServerConfig: async () => false,
        getServerConfig: async () => ({ uri: '' })
      };
    }
  }

  // Always render immediately - use safe defaults for all communication methods
  const serverStatus = connectionStatus || communicationMethods?.serverStatus || 'disconnected';
  const availableTools = communicationMethods?.availableTools || [];
  const sendMessage = communicationMethods?.sendMessage || (async () => 'Communication not available');
  const refreshTools = communicationMethods?.refreshTools || (async () => []);
  const forceReconnect = communicationMethods?.forceReconnect || (async () => false);

  // Component mounting and stability tracking
  useEffect(() => {
    setIsComponentMounted(true);
    logMessage(`[Sidebar] Component mounted (ID: ${componentId.current})`);
    
    // Mark initialization as complete after a brief delay
    const initTimer = setTimeout(() => {
      setIsInitializing(false);
      logMessage(`[Sidebar] Component initialization completed (ID: ${componentId.current})`);
    }, 100);
    
    return () => {
      clearTimeout(initTimer);
      setIsComponentMounted(false);
      logMessage(`[Sidebar] Component unmounting (ID: ${componentId.current})`);
    };
  }, []);

  // Prevent rendering if component is not properly mounted
  const isStable = isComponentMounted && !isInitializing;

  // Debug logging for serverStatus changes
  useEffect(() => {
    if (isStable) {
      logMessage(`[Sidebar] serverStatus changed to: "${serverStatus}", passing to ServerStatus component`);
    }
  }, [serverStatus, isStable]);

  // Monitor activeSidebarManager availability for debugging
  useEffect(() => {
    // Initial check
    checkActiveSidebarManager();
    
    // Periodic monitoring to detect if reference gets lost
    const monitorInterval = setInterval(() => {
      const available = checkActiveSidebarManager();
      if (!available) {
        logMessage('[Sidebar] WARNING: activeSidebarManager reference lost - this may cause push mode issues');
      }
    }, 2000); // Check every 2 seconds

    return () => {
      clearInterval(monitorInterval);
    };
  }, []);

  // Enhanced event bus integration for real-time updates
  useEffect(() => {
    const unsubscribeCallbacks: (() => void)[] = [];

    // Listen for connection status changes
    const unsubscribeConnection = eventBus.on('connection:status-changed', (data) => {
      logMessage(`[Sidebar] Connection status event received: ${data.status}${data.error ? ` (${data.error})` : ''}`);

      // The connection store will be updated by the MCP client,
      // but we can add additional UI feedback here if needed
      if (data.status === 'connected') {
        // Automatically refresh tools when connection is established
        logMessage('[Sidebar] Connection established, refreshing tools...');
        refreshTools(true).catch(error => {
          logMessage(`[Sidebar] Failed to refresh tools after connection: ${error}`);
        });
      }
    });
    unsubscribeCallbacks.push(unsubscribeConnection);

    // Listen for tool updates
    const unsubscribeTools = eventBus.on('tool:list-updated', (data) => {
      logMessage(`[Sidebar] Tool list updated event received: ${data.tools.length} tools`);
      // Tools are already updated in the store by the MCP client
      // We can add UI feedback here if needed
    });
    unsubscribeCallbacks.push(unsubscribeTools);

    // Listen for tool execution events for better user feedback
    const unsubscribeToolExecution = eventBus.on('tool:execution-completed', (data) => {
      logMessage(`[Sidebar] Tool execution completed: ${data.execution.toolName} (ID: ${data.execution.id})`);
      // Could show success notifications or update UI state
    });
    unsubscribeCallbacks.push(unsubscribeToolExecution);

    const unsubscribeToolError = eventBus.on('tool:execution-failed', (data) => {
      logMessage(`[Sidebar] Tool execution failed: ${data.toolName} - ${data.error}`);
      // Could show error notifications
    });
    unsubscribeCallbacks.push(unsubscribeToolError);

    // Listen for context bridge events to handle extension lifecycle
    const unsubscribeBridgeInvalidated = eventBus.on('context:bridge-invalidated', (data) => {
      logMessage(`[Sidebar] Context bridge invalidated: ${data.error}`);
      setExtensionContextInvalid(true);
      setInitializationError('Extension was reloaded. Please refresh the page to restore functionality.');
    });
    unsubscribeCallbacks.push(unsubscribeBridgeInvalidated);

    const unsubscribeBridgeRestored = eventBus.on('context:bridge-restored', () => {
      logMessage('[Sidebar] Context bridge restored');
      setExtensionContextInvalid(false);
      if (initializationError?.includes('Extension was reloaded')) {
        setInitializationError(null);
      }
      // Try to reconnect when context is restored
      forceReconnect().catch(error => {
        logMessage(`[Sidebar] Failed to reconnect after context restoration: ${error}`);
      });
    });
    unsubscribeCallbacks.push(unsubscribeBridgeRestored);

    // Cleanup all event listeners
    return () => {
      unsubscribeCallbacks.forEach(unsubscribe => unsubscribe());
    };
  }, [refreshTools, forceReconnect, initializationError]);

  // Initial tool loading when component mounts and connection is available
  useEffect(() => {
    const loadInitialTools = async () => {
      if (serverStatus === 'connected' && availableTools.length === 0) {
        logMessage('[Sidebar] Component mounted with connection, loading initial tools...');
        try {
          await refreshTools(true);
        } catch (error) {
          logMessage(`[Sidebar] Failed to load initial tools: ${error}`);
        }
      }
    };

    // Small delay to ensure everything is initialized
    const timeoutId = setTimeout(loadInitialTools, 1000);
    return () => clearTimeout(timeoutId);
  }, [serverStatus, availableTools.length]);

  // Use store values with fallbacks to initial preferences
  const isMinimized = storeSidebarMinimized ?? (initialPreferences?.isMinimized ?? false);
  const sidebarWidth = storeSidebarWidth || initialPreferences?.sidebarWidth || SIDEBAR_DEFAULT_WIDTH;
  const isPushMode = preferences.isPushMode ?? initialPreferences?.isPushMode ?? false;
  const autoSubmit = preferences.autoSubmit ?? initialPreferences?.autoSubmit ?? false;

  // Debug logging for state tracking
  useEffect(() => {
    logMessage(`[Sidebar] State update - visible: ${sidebarVisible}, minimized: ${isMinimized}, pushMode: ${isPushMode}, width: ${sidebarWidth}`);
  }, [sidebarVisible, isMinimized, isPushMode, sidebarWidth]);

  // Usage statistics: once per page load, the first time the sidebar is open in a tab the user can see.
  useEffect(() => {
    if (sidebarSeen || !sidebarVisible || isMinimized) return undefined;
    const report = () => {
      if (sidebarSeen || document.visibilityState !== 'visible') return;
      sidebarSeen = true;
      telemetry('sidebar_seen');
    };
    report();
    document.addEventListener('visibilitychange', report);
    return () => document.removeEventListener('visibilitychange', report);
  }, [sidebarVisible, isMinimized]);

  // Local UI state that doesn't need to be in the store
  const [view, setView] = useState<'home' | 'advanced'>('home');
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isTransitioning, setIsTransitioning] = useState(false);
  const [isInputMinimized, setIsInputMinimized] = useState(false);

  const sidebarRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const isResizingRef = useRef(false);
  const previousWidthRef = useRef(SIDEBAR_DEFAULT_WIDTH);
  const transitionTimerRef = useRef<number | null>(null);

  // Helper function to wait for SidebarManager to become available with retry mechanism
  const waitForSidebarManager = useCallback(async (maxRetries = 10, baseDelay = 50): Promise<any> => {
    for (let attempt = 0; attempt < maxRetries; attempt++) {
      const sidebarManager = (window as any).activeSidebarManager;
      if (sidebarManager) {
        logMessage(`[Sidebar] activeSidebarManager found after ${attempt} attempts`);
        return sidebarManager;
      }
      
      // Exponential backoff: 50ms, 100ms, 200ms, 400ms, etc.
      const delay = baseDelay * Math.pow(2, attempt);
      logMessage(`[Sidebar] activeSidebarManager not available, retrying in ${delay}ms (attempt ${attempt + 1}/${maxRetries})`);
      
      await new Promise(resolve => setTimeout(resolve, delay));
    }
    
    logMessage(`[Sidebar] activeSidebarManager not available after ${maxRetries} attempts`);
    return null;
  }, []);

  // --- Theme Application Logic ---
  const applyTheme = useCallback(async (selectedTheme: Theme) => {
    try {
      // Use retry mechanism to wait for SidebarManager
      const sidebarManager = await waitForSidebarManager(5, 50); // Shorter retry for theme application
      
      if (!sidebarManager) {
        logMessage('[Sidebar] Sidebar manager not available for theme application - will apply when ready.');
        return;
      }

      // OPTIMIZATION: Theme application is now CSS-only and doesn't trigger re-renders
      try {
        const success = sidebarManager.applyThemeClass(selectedTheme);
        if (!success) {
          logMessage('[Sidebar] Theme application failed but continuing...');
        }
      } catch (error) {
        logMessage(`[Sidebar] Theme application error: ${error instanceof Error ? error.message : String(error)}`);
      }
    } catch (error) {
      logMessage(`[Sidebar] Error waiting for SidebarManager during theme application: ${error instanceof Error ? error.message : String(error)}`);
    }
  }, [waitForSidebarManager]);

  // Effect to apply theme and listen for system changes
  // OPTIMIZATION: Throttle theme changes to avoid excessive calls
  const lastThemeChangeRef = useRef<number>(0);

  useEffect(() => {
    // Throttle theme applications to once every 100ms
    const now = Date.now();
    if (now - lastThemeChangeRef.current < 100) {
      return;
    }
    lastThemeChangeRef.current = now;

    // Apply theme safely without blocking
    try {
      applyTheme(theme);
    } catch (error) {
      logMessage(
        `[Sidebar] Theme application error during useEffect: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    const handleChange = () => {
      if (theme === 'system') {
        const changeNow = Date.now();
        if (changeNow - lastThemeChangeRef.current < 100) {
          return; // Throttle system theme changes
        }
        lastThemeChangeRef.current = changeNow;

        try {
          applyTheme('system'); // Re-apply system theme on change
        } catch (error) {
          logMessage(`[Sidebar] Theme reapplication error: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    };

    // Add listener regardless of theme, but only re-apply if theme is 'system'
    mediaQuery.addEventListener('change', handleChange);

    // Cleanup listener
    return () => {
      mediaQuery.removeEventListener('change', handleChange);
    };
  }, [theme, applyTheme]);
  // --- End Theme Application Logic ---

  // Re-decide push or overlay when the window changes size.
  const [windowWidth, setWindowWidth] = useState(window.innerWidth);
  useEffect(() => {
    const onResize = () => setWindowWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Apply push mode when settings change - with robust retry mechanism
  useEffect(() => {
    logMessage(`[Sidebar] Push mode effect triggered - visible: ${sidebarVisible}, pushMode: ${isPushMode}, minimized: ${isMinimized}, width: ${sidebarWidth}`);
    
    // Use async function to handle the retry mechanism
    const applyPushModeSettings = async () => {
      try {
        // Wait for SidebarManager to become available with retry
        const sidebarManager = await waitForSidebarManager();
        
        if (sidebarManager) {
          logMessage(`[Sidebar] activeSidebarManager available: true`);
          
          try {
            // Apply push mode settings when visible
            if (sidebarVisible) {
              logMessage(
                `[Sidebar] Applying push mode (${isPushMode}, minimized: ${isMinimized}) and width (${sidebarWidth})`
              );
              sidebarManager.setPushContentMode(
                isPushMode,
                isMinimized ? SIDEBAR_MINIMIZED_WIDTH : sidebarWidth,
                isMinimized,
              );
            } else {
              // Ensure push mode is disabled when sidebar is hidden
              logMessage('[Sidebar] Disabling push mode - sidebar not visible');
              sidebarManager.setPushContentMode(false);
            }
          } catch (error) {
            logMessage(
              `[Sidebar] Error applying push mode settings: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        } else {
          logMessage('[Sidebar] activeSidebarManager not available after retries - cannot apply push mode');
        }
      } catch (error) {
        logMessage(
          `[Sidebar] Error in push mode application process: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    };

    // Execute the async function
    applyPushModeSettings();
  }, [isPushMode, sidebarWidth, isMinimized, sidebarVisible, waitForSidebarManager, windowWidth]);

  // Cleanup: Ensure push mode is disabled when component unmounts - with retry mechanism
  useEffect(() => {
    return () => {
      // Use async cleanup with retry mechanism
      const cleanupPushMode = async () => {
        try {
          const sidebarManager = await waitForSidebarManager(5, 50); // Shorter retry for cleanup
          if (sidebarManager) {
            logMessage('[Sidebar] Component unmounting - disabling push mode');
            sidebarManager.setPushContentMode(false);
          } else {
            logMessage('[Sidebar] Component unmounting - could not access SidebarManager for cleanup');
          }
        } catch (error) {
          logMessage(`[Sidebar] Error during push mode cleanup: ${error instanceof Error ? error.message : String(error)}`);
        }
      };

      cleanupPushMode();
    };
  }, [waitForSidebarManager]);

  // Simple transition management
  const startTransition = () => {
    // Clear any existing timer
    if (transitionTimerRef.current !== null) {
      clearTimeout(transitionTimerRef.current);
    }

    setIsTransitioning(true);

    // Add visual feedback to sidebar during transition
    if (sidebarRef.current) {
      sidebarRef.current.classList.add('sidebar-transitioning');
    }

    // Set timeout to end transition
    transitionTimerRef.current = window.setTimeout(() => {
      setIsTransitioning(false);
      if (sidebarRef.current) {
        sidebarRef.current.classList.remove('sidebar-transitioning');
      }
      transitionTimerRef.current = null;
    }, 500) as unknown as number;
  };

  const handleToggleMinimize = () => {
    startTransition();

    // Add a subtle bounce effect to the toggle
    if (sidebarRef.current) {
      sidebarRef.current.style.transform = 'scale(0.98)';
      setTimeout(() => {
        if (sidebarRef.current) {
          sidebarRef.current.style.transform = '';
        }
      }, 100);
    }

    toggleMinimize('user action');
  };

  const toggleInputMinimize = () => setIsInputMinimized(prev => !prev);

  const handleResize = useCallback(
    (width: number) => {
      // Mark as resizing to prevent unnecessary updates
      if (!isResizingRef.current) {
        isResizingRef.current = true;

        if (sidebarRef.current) {
          sidebarRef.current.classList.add('resizing');
        }
      }

      // Enforce minimum width constraint
      const constrainedWidth = Math.max(SIDEBAR_DEFAULT_WIDTH, width);

      // Update push mode styles if enabled
      if (isPushMode) {
        try {
          const sidebarManager = (window as any).activeSidebarManager;
          if (sidebarManager && typeof sidebarManager.updatePushModeStyles === 'function') {
            sidebarManager.updatePushModeStyles(constrainedWidth);
          }
        } catch (error) {
          logMessage(
            `[Sidebar] Error updating push mode styles: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }

      // Debounce the state update for better performance
      if (window.requestAnimationFrame) {
        window.requestAnimationFrame(() => {
          resizeSidebar(constrainedWidth);

          // End resize after a short delay
          if (transitionTimerRef.current !== null) {
            clearTimeout(transitionTimerRef.current);
          }

          transitionTimerRef.current = window.setTimeout(() => {
            if (sidebarRef.current) {
              sidebarRef.current.classList.remove('resizing');
            }

            // Store current width for future reference
            previousWidthRef.current = constrainedWidth;
            isResizingRef.current = false;
            transitionTimerRef.current = null;
          }, 200) as unknown as number;
        });
      } else {
        resizeSidebar(constrainedWidth);
      }
    },
    [isPushMode],
  );

  const handlePushModeToggle = (checked: boolean) => {
    updatePreferences({ isPushMode: checked });
    logMessage(`[Sidebar] Push mode ${checked ? 'enabled' : 'disabled'}`);
  };

  const handleAutoSubmitToggle = (checked: boolean) => {
    updatePreferences({ autoSubmit: checked });
    logMessage(`[Sidebar] Auto submit ${checked ? 'enabled' : 'disabled'}`);
  };

  const handleClearTools = () => {
    logMessage('[Sidebar] Clear tools requested - functionality deprecated');
    // Note: Tool clearing is now handled by the store/MCP client
    // This is kept for UI compatibility but doesn't clear anything
  };

  const handleRefreshTools = async () => {
    logMessage('[Sidebar] Refreshing tools');
    setIsRefreshing(true);
    try {
      await refreshTools(true);
      logMessage('[Sidebar] Tools refreshed successfully');
    } catch (error) {
      logMessage(
        `[Sidebar] Error refreshing tools (non-blocking): ${error instanceof Error ? error.message : String(error)}`,
      );
      // Don't show error to user - this is a background operation
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleThemeToggle = () => {
    const currentIndex = THEME_CYCLE.indexOf(theme);
    const nextIndex = (currentIndex + 1) % THEME_CYCLE.length;
    const nextTheme = THEME_CYCLE[nextIndex];
    setTheme(nextTheme);
    logMessage(`[Sidebar] Theme toggled to: ${nextTheme}`);
  };

  // Transform availableTools to match the expected format for InstructionManager
  const formattedTools = availableTools.map(tool => ({
    name: tool.name,
    schema: tool.schema,
    description: tool.description || '', // Ensure description is always a string
  }));

  // Expose availableTools globally for popover access
  if (typeof window !== 'undefined') {
    (window as any).availableTools = availableTools;
  }

  // Helper to get the current theme icon name
  const getCurrentThemeIcon = (): 'sun' | 'moon' | 'laptop' => {
    switch (theme) {
      case 'light':
        return 'sun';
      case 'dark':
        return 'moon';
      case 'system':
        return 'laptop';
      default:
        return 'laptop'; // Default to system
    }
  };

  const sectionClass = 'border-b border-slate-200 dark:border-slate-800';
  const summaryClass = 'cursor-pointer py-2 text-sm font-medium text-slate-800 dark:text-slate-200';
  const headerButtonClass =
    'h-7 w-7 rounded-md text-slate-500 hover:text-slate-700 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-slate-200 dark:hover:bg-slate-800';

  return (
    <div
      ref={sidebarRef}
      className={cn(
        'fixed top-0 right-0 h-screen bg-white dark:bg-slate-900 shadow-lg z-50 flex flex-col border-l border-slate-200 dark:border-slate-700 sidebar',
        isPushMode ? 'push-mode' : '',
        isResizingRef.current ? 'resizing' : '',
        isMinimized ? 'collapsed' : '',
        isTransitioning ? 'sidebar-transitioning' : '',
      )}
      style={{ width: isMinimized ? `${SIDEBAR_MINIMIZED_WIDTH}px` : `${sidebarWidth}px` }}>
      {/* Resize Handle - only visible when not minimized */}
      {!isMinimized && (
        <ResizeHandle
          onResize={handleResize}
          minWidth={SIDEBAR_DEFAULT_WIDTH}
          maxWidth={500}
          className="absolute left-0 top-0 bottom-0 w-1 cursor-ew-resize hover:bg-indigo-400 dark:hover:bg-indigo-600 z-[60] transition-colors duration-300"
        />
      )}

      {/* Header - Adjust content based on isMinimized */}
      <div className="bg-white dark:bg-slate-800 border-b border-slate-200 dark:border-slate-700 flex items-center justify-between flex-shrink-0 sidebar-header">
        {!isMinimized ? (
          <>
            <a
              href="https://mcpsuperassistant.ai/"
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Visit MCP Super Assistant Website"
              className="flex items-center gap-2 no-underline">
              <img src={chrome.runtime.getURL('icon-34.png')} alt="SuperAssistant logo" className="w-5 h-5 rounded" />
              <span className="text-sm font-semibold tracking-tight text-slate-800 dark:text-slate-100">
                MCP SuperAssistant
              </span>
            </a>
            <div className="flex items-center gap-1">
              <Button
                variant="ghost"
                size="icon"
                onClick={() => setView(v => (v === 'home' ? 'advanced' : 'home'))}
                aria-label={view === 'home' ? 'Advanced' : 'Back'}
                title={view === 'home' ? 'Advanced' : 'Back'}
                className={headerButtonClass}>
                <Icon name={view === 'home' ? 'settings' : 'chevron-left'} size="sm" />
              </Button>
              {/* Theme Toggle Button */}
              <Button
                variant="ghost"
                size="icon"
                onClick={handleThemeToggle}
                aria-label={`Toggle theme (current: ${theme})`}
                title="Toggle theme"
                className="h-7 w-7 rounded-md text-slate-500 hover:text-slate-700 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-slate-200 dark:hover:bg-slate-800">
                <Icon name={getCurrentThemeIcon()} size="sm" />
                <span className="sr-only">Toggle theme</span>
              </Button>
              {/* Minimize Button */}
              <Button
                variant="ghost"
                size="icon"
                onClick={handleToggleMinimize}
                aria-label="Minimize sidebar"
                title="Minimize sidebar"
                className="h-7 w-7 rounded-md text-slate-500 hover:text-slate-700 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-slate-200 dark:hover:bg-slate-800">
                <Icon name="chevron-right" className="h-4 w-4" />
              </Button>
            </div>
          </>
        ) : (
          // Minimized rail: expand chevron, logo, and glanceable status dot
          <div className="flex flex-col items-center gap-2 w-full">
            <Button
              variant="ghost"
              size="icon"
              onClick={handleToggleMinimize}
              aria-label="Expand sidebar"
              title="Expand sidebar"
              className="h-7 w-7 rounded-md text-slate-500 hover:text-slate-700 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-slate-200 dark:hover:bg-slate-800">
              <Icon name="chevron-left" className="h-4 w-4" />
            </Button>
            <img src={chrome.runtime.getURL('icon-34.png')} alt="SuperAssistant logo" className="w-5 h-5 rounded" />
            <span
              className={cn('w-2 h-2 rounded-full', STATUS_DOT[overall.tone])}
              role="img"
              aria-label={overall.label}
              title={overall.label}
            />
          </div>
        )}
      </div>

      {/* Main Content Area - Using sliding panel approach */}
      <div className="sidebar-inner-content flex-1 relative overflow-hidden bg-white dark:bg-slate-900">
        {/* Virtual slide - content always at full width */}
        <div
          ref={contentRef}
          className={cn(
            'absolute top-0 bottom-0 right-0 transition-transform duration-200 ease-in-out',
            isMinimized ? 'translate-x-full' : 'translate-x-0',
            isTransitioning ? 'will-change-transform' : '',
          )}
          style={{ width: `${sidebarWidth}px` }}>
          <div className="flex flex-col h-full">
            {/* Critical Error Display - Only show for severe failures, never block UI */}
            {initializationError && (
              <div className="bg-slate-50 dark:bg-slate-800 border-b border-slate-200 dark:border-slate-700 p-3 flex-shrink-0">
                <div className="flex items-center justify-between">
                  <div className="flex items-start space-x-2">
                    <Icon name="alert-triangle" size="sm" className="text-amber-600 dark:text-amber-400 mt-0.5" />
                    <div className="flex-1">
                      <Typography variant="subtitle" className="text-slate-800 dark:text-slate-200 font-medium">
                        {extensionContextInvalid ? 'SuperAssistant was updated' : 'Something went wrong'}
                      </Typography>
                      <Typography variant="caption" className="text-slate-600 dark:text-slate-300">
                        {extensionContextInvalid
                          ? 'Refresh this page to keep using it.'
                          : `Some things may not work: ${initializationError}`
                        }
                      </Typography>
                      {extensionContextInvalid && (
                        <div className="mt-2">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => window.location.reload()}
                            className="border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 mr-2">
                            Refresh page
                          </Button>
                        </div>
                      )}
                    </div>
                  </div>
                  {!extensionContextInvalid && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setInitializationError(null)}
                      className="border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700">
                      Dismiss
                    </Button>
                  )}
                </div>
              </div>
            )}

            <div className="flex-1 min-h-0 px-3 py-3 overflow-y-auto overscroll-contain scrollbar-thin scrollbar-thumb-slate-300 dark:scrollbar-thumb-slate-600 scrollbar-track-transparent">
              <div className={cn('space-y-3', { hidden: view !== 'home' })}>
                {starterTip && (
                  <p className="rounded-md border border-indigo-200 dark:border-indigo-800 bg-indigo-50 dark:bg-indigo-900/20 p-2.5 text-xs text-indigo-900 dark:text-indigo-200">
                    Press Send, then click Allow on the card that appears.
                  </p>
                )}
                <Home onReconnect={() => void forceReconnect()} />
                <ConsentBanner />
              </div>

              {/* Always mounted: InstructionManager does the auto-insert. */}
              <div className={cn({ hidden: view !== 'advanced' })}>
                <details open className={sectionClass}>
                  <summary className={summaryClass}>Connection</summary>
                  <div className="-mx-3">
                    <ServerStatus status={serverStatus} />
                  </div>
                </details>
                <details className={sectionClass}>
                  <summary className={summaryClass}>Tools</summary>
                  <div className="pb-3">
                    <AvailableTools
                      tools={availableTools}
                      onExecute={sendMessage}
                      onRefresh={handleRefreshTools}
                      isRefreshing={isRefreshing}
                    />
                  </div>
                </details>
                <details className={sectionClass}>
                  <summary className={summaryClass}>Instructions</summary>
                  <div className="pb-3">
                    <InstructionManager adapter={adapter} tools={formattedTools} />
                  </div>
                </details>
                <details className={sectionClass}>
                  <summary className={summaryClass}>Automation and layout</summary>
                  <Settings />
                </details>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default Sidebar;
