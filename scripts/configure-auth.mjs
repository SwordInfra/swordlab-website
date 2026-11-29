import { readFile, writeFile } from 'node:fs/promises';
const [databaseId,siteKey,ids] = process.argv.slice(2);
if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(databaseId||'') ||
    !/^[A-Za-z0-9_-]{10,128}$/.test(siteKey||'') ||
    !ids || !ids.split(',').every(id=>/^[a-p]{32}$/.test(id))) {
  console.error('Usage: npm run configure:auth -- <D1 database UUID> <Turnstile public site key> <comma-separated extension IDs>');
  process.exit(1);
}
const config=JSON.parse(await readFile(new URL('../wrangler.jsonc',import.meta.url),'utf8'));
config.routes=[{pattern:'swordlab.dev',custom_domain:true}];
config.d1_databases=[{binding:'AUTH_DB',database_name:'swordlab-db-auth',database_id:databaseId,migrations_dir:'migrations/auth'}];
config.send_email=[{name:'EMAIL',allowed_sender_addresses:['verify@swordlab.dev']}];
config.vars={AUTH_ORIGIN:'https://swordlab.dev',TURNSTILE_SITE_KEY:siteKey,WEBLIBRARY_EXTENSION_IDS:ids};
await writeFile(new URL('../wrangler.auth.jsonc',import.meta.url),JSON.stringify(config,null,2)+'\n',{mode:0o600});
console.log('Generated wrangler.auth.jsonc. Secrets are configured separately via Wrangler.');
