/** Tell the background a usage-statistics feature fired. The background maps the tab URL to a site enum and applies opt-out/caps. */
export function telemetry(
  feature: 'auto_execute' | 'chip' | 'sidebar' | 'instructions' | 'card' | 'sidebar_seen',
  extra?: { auto?: boolean },
): void {
  try {
    chrome.runtime.sendMessage({ type: 'telemetry', feature, ...extra }).catch(() => {});
  } catch {
    // extension context invalidated (reload/update)
  }
}
