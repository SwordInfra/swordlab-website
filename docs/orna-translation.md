# Orna translation (BYOK)

All signed-in, activated Orna accounts (Free, Plus, Pro) can configure a user-owned DeepSeek API key in Console → Orna → Reader. Model identifiers are configurable; the provider is fixed to DeepSeek. The service stores a single encrypted key/model payload per user; no text, translation history, subscription-specific gate, or device fields. Configuration is independent of Cloud Sync.

Web config GET/POST/DELETE: /api/products/orna/translation/config (verified session, same-origin mutations). GET/POST only return configured state and model, never a key. Extension config GET: /api/orna/v1/translation/config (authenticated admitted extension session); only retrieves the caller's credential. Responses are no-store. Model-only updates preserve the key. Disabling or deleting the saved key affects future requests; revoke the key at DeepSeek to invalidate previously obtained credentials.

## Deployment

Before releasing the client, generate a dedicated 32-byte random AES key (base64url). Configure ORNA_TRANSLATION_KEYRING as a dashboard-managed Worker text environment variable containing a JSON object mapping v1 to that key, and use the configured ORNA_TRANSLATION_KEY_VERSION (v1 in wrangler.jsonc). The deployment preserves dashboard variables with keep_vars; never commit the keyring value to the repository, print it, or expose it to the client. The dashboard text binding is intentionally retrievable for migration; restrict Worker/account access because authorized management users can read it. Back up the keyring independently before migrating. User API keys remain encrypted in D1; this setting affects only the server encryption key. Apply auth migration 0051_orna_translation_config.sql once through the existing D1 migration process. During rotation retain old versions until credentials are replaced or re-encrypted. No configuration changes depend on the storage OAuth keyring.

Selected text goes from the extension directly to https://api.deepseek.com/chat/completions upon an explicit translation action. DeepSeek bills the user's account. No SwordLab proxy, history or server translation logs.
