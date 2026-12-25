import { readFileSync } from 'node:fs';

const packageJson = JSON.parse(readFileSync('./package.json', 'utf8'));

/**
 * @prop default_locale
 * if you want to support multiple languages, you can use the following reference
 * https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Internationalization
 *
 * @prop browser_specific_settings
 * Must be unique to your extension to upload to addons.mozilla.org
 * (you can delete if you only want a chrome extension)
 *
 * @prop permissions
 * Firefox doesn't support sidePanel (It will be deleted in manifest parser)
 *
 * @prop content_scripts
 * css: ['content.css'], // public folder
 */
const manifest = {
  manifest_version: 3,
  default_locale: 'en',
  name: 'MCP SuperAssistant',
  browser_specific_settings: {
    gecko: {
      id: 'admin@mcpsuperassistant.ai', // must match the published AMO listing
      // Firefox 140+ built-in consent; telemetry.ts honours it.
      data_collection_permissions: { required: ['none'], optional: ['technicalAndInteraction'] },
    },
  },
  version: packageJson.version,
  description: 'Let ChatGPT, Gemini, Claude and other AI chats read your tabs, fill in forms, and use your apps and files. Nothing to code.',
  host_permissions: [
    '*://*.perplexity.ai/*',
    '*://*.chat.openai.com/*',
    '*://*.chatgpt.com/*',
    '*://*.grok.com/*',
    '*://*.x.com/*',
    '*://*.twitter.com/*',
    '*://*.gemini.google.com/*',
    '*://*.aistudio.google.com/*',
    '*://*.openrouter.ai/*',
    '*://*.chat.deepseek.com/*',
    '*://*.t3.chat/*',
    '*://*.chat.mistral.ai/*',
    '*://*.kimi.com/*',
    '*://*.kimi.ai/*',
    '*://*.chat.z.ai/*',
    '*://*.chat.qwen.ai/*',
    '*://*.claude.ai/*',

  ],

  permissions: ['storage', 'scripting', 'activeTab', 'alarms'],
  optional_host_permissions: ['<all_urls>'],
  options_page: 'options/index.html',
  commands: {
    'capture-page': {
      suggested_key: {
        default: 'Alt+Shift+A',
        mac: 'Alt+Shift+A',
      },
      description: 'Send current page to your AI',
    },
  },
  background: {
    service_worker: 'background.js',
    type: 'module',
  },
  // No popup: a click is handled in the background (send this page to your AI).
  action: {
    default_icon: 'icon-34.png',
    default_title: 'Send this page to your AI',
  },
  // chrome_url_overrides: {
  //   newtab: 'new-tab/index.html',
  // },
  icons: {
    128: 'icon-128.png',
    34: 'icon-34.png',
    16: 'icon-16.png',
  },
  content_scripts: [
    // {
    //   matches: ['http://*/*', 'https://*/*', '<all_urls>'],
    //   js: ['content/index.iife.js'],
    // },
    // Specific content script for perplexity.ai tool call parsing
    {
      matches: ['*://*.perplexity.ai/*'],
      js: ['content/index.iife.js'],
      run_at: 'document_idle',
    },
    // Specific content script for ChatGPT tool call parsing
    {
      matches: ['*://*.chat.openai.com/*', '*://*.chatgpt.com/*'],
      js: ['content/index.iife.js'],
      run_at: 'document_idle',
    },
    // Specific content script for grok.com tool call parsing
    {
      matches: ['*://*.grok.com/*'],
      js: ['content/index.iife.js'],
      run_at: 'document_idle',
    },
    // Specific content script for x.com and twitter.com tool call parsing (Grok integration)
    {
      matches: ['*://*.x.com/*', '*://*.twitter.com/*', '*://*.x.com/i/grok*', '*://*.twitter.com/i/grok*'],
      js: ['content/index.iife.js'],
      run_at: 'document_idle',
    },
    // Specific content script for Gemini tool call parsing
    {
      matches: ['*://*.gemini.google.com/*'],
      js: ['content/index.iife.js'],
      run_at: 'document_idle',
    },
    // Specific content script for AiStudio tool call parsing
    {
      matches: ['*://*.aistudio.google.com/*'],
      js: ['content/index.iife.js'],
      run_at: 'document_idle',
    },
    // Specific content script for OpenRouter tool call parsing
    {
      matches: ['*://*.openrouter.ai/*'],
      js: ['content/index.iife.js'],
      run_at: 'document_idle',
    },
    // Specific content script for DeepSeek tool call parsing
    {
      matches: ['*://*.chat.deepseek.com/*'],
      js: ['content/index.iife.js'],
      run_at: 'document_idle',
    },
    // Specific content script for Kagi tool call parsing
    {
      matches: ['*://*.kagi.com/*'],
      js: ['content/index.iife.js'],
      run_at: 'document_idle',
    },
    // Specific content script for T3 Chat tool call parsing
    {
      matches: ['*://*.t3.chat/*'],
      js: ['content/index.iife.js'],
      run_at: 'document_idle',
    },
    // Specific content script for Mistral AI tool call parsing
    {
      matches: ['*://*.chat.mistral.ai/*'],
      js: ['content/index.iife.js'],
      run_at: 'document_idle',
    },
    // GitHub Copilot is not listed: the background registers it once github.com access is granted.
    // Specific content script for Kimi
    {
      matches: ['*://*.kimi.com/*', '*://*.kimi.ai/*'],
      js: ['content/index.iife.js'],
      run_at: 'document_idle',
    },
    // Specific content script for chat.z.ai
    {
      matches: ['*://*.chat.z.ai/*'],
      js: ['content/index.iife.js'],
      run_at: 'document_idle',
    },
    {
      matches: ['*://*.chat.qwen.ai/*'],
      js: ['content/index.iife.js'],
      run_at: 'document_idle',
    },
    // Specific content script for Claude.ai tool call parsing
    {
      matches: ['*://*.claude.ai/*'],
      js: ['content/index.iife.js'],
      run_at: 'document_idle',
    },

  ],
  // devtools_page: 'devtools/index.html',
  web_accessible_resources: [
    {
      resources: ['*.js', '*.css', 'content/*.css', '*.svg', 'icon-128.png', 'icon-34.png', 'icon-16.png'],
      matches: [] as string[], // filled in below: only the sites we run on
    },
  ],
  // side_panel: {
  //   default_path: 'side-panel/index.html',
  // },
} satisfies chrome.runtime.ManifestV3;

// Only the supported sites may load our files. These matches must end in "/*".
manifest.web_accessible_resources[0].matches = [
  ...new Set<string>(manifest.content_scripts.flatMap(c => c.matches).filter(m => m.endsWith('/*'))),
  '*://*.github.com/*', // registered at runtime
];

export default manifest;
