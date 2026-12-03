// Shared source for the local and Access-protected previews. Never served as public assets.

export const pricing=`<main id="main" class="shell billing-page">
  <header class="billing-intro">
    <div class="product-brand"><img src="/assets/orna.png" width="46" height="46" alt=""><span>Orna</span></div>
    <h1>Your reading. <em>Your choice.</em></h1>
    <p>Start free. Take your reading library further with Orna Cloud.</p>
  </header>
  <section class="billing-grid" aria-label="Orna plans">
    <article class="billing-plan">
      <h2>Free</h2><p class="billing-tagline">Your personal reading space.</p>
      <p class="billing-price"><strong>$0</strong><span>/ mo</span></p>
      <a class="secondary billing-cta" href="/products/orna/download/">Get started</a>
      <div class="billing-entitlements"><h3>Free forever</h3><ul>
        <li>Unlimited local records</li><li>Complete reading library</li><li>Automatic reading progress</li><li>Backup and restore</li>
      </ul></div>
    </article>
    <article class="billing-plan billing-featured">
      <h2>Plus</h2><p class="billing-tagline">All devices. Same page.</p>
      <p class="billing-price"><strong>$5</strong><span>/ mo</span></p>
      <button class="primary billing-cta" disabled>Get Plus</button>
      <div class="billing-entitlements"><h3>Everything in Free, plus</h3><ul>
        <li>20 GB cloud storage</li><li>1,000 synced records</li><li>3 connected devices</li><li>Library and online PDF progress sync</li><li>Online PDF storage</li>
      </ul></div>
    </article>
    <article class="billing-plan">
      <h2>Pro</h2><p class="billing-tagline">A home for everything you read.</p>
      <p class="billing-price"><strong>$10</strong><span>/ mo</span></p>
      <button class="secondary billing-cta" disabled>Get Pro</button>
      <div class="billing-entitlements"><h3>Everything in Plus, plus</h3><ul>
        <li>100 GB cloud storage</li><li>Unlimited synced records</li><li>10 connected devices</li><li>Local PDF cloud storage</li><li>Local PDF progress sync</li>
      </ul></div>
    </article>
  </section>
  <aside class="billing-privacy"><strong>Privacy comes first.</strong><p>Your library stays local by default. Cloud sync is always your choice.</p></aside>
  <p class="billing-preview-note">Design preview · Purchases and trials are not available.</p>
</main>
`;

export const trial=`<aside class="billing-install-trial" aria-labelledby="trial-title">
  <p class="billing-install-free">Free to install. No account required.</p>
  <div class="billing-trial-offer">
    <svg viewBox="0 0 24 24" width="32" height="32" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true"><path d="M3 8h18v4H3zM5 12v9h14v-9M12 8v13M12 8H8a3 3 0 1 1 3-3zM12 8h4a3 3 0 1 0-3-3z"/></svg>
    <div><h2 id="trial-title">7 days of Orna Pro, on us.</h2><p>Experience your complete cloud reading library for free. No credit card required.</p></div>
  </div>
</aside>
`;

export const subscription=`<main class="orna-settings-main">
  <div class="settings-breadcrumb">Settings / Subscription</div>
  <h1>Subscription</h1>
  <p class="settings-description">Manage your Orna plan and cloud usage.</p>
  <section class="settings-card billing-subscription" aria-label="Current plan">
    <div class="billing-subscription-head"><div><p>Current plan</p><h2>Orna Plus</h2><p>$5 / month</p></div><button type="button" class="secondary" disabled>Manage plan</button></div>
    <div class="billing-usage"><div><span>Cloud storage</span><span>6.4 / 20 GB</span></div><progress aria-label="Cloud storage" max="20" value="6.4"></progress></div>
    <div class="billing-usage"><div><span>Synced records</span><span>328 / 1,000</span></div><progress aria-label="Synced records" max="1000" value="328"></progress></div>
    <div class="billing-usage"><div><span>Connected devices</span><span>2 / 3</span></div><progress aria-label="Connected devices" max="3" value="2"></progress></div>
    <p class="billing-preview-note">Illustrative usage · Not connected to an account or billing service.</p>
  </section>
</main>
`;

export const css=`/* Preview-only; use SwordLab's existing dark/light design tokens. */
.billing-page { padding-block: 56px 48px; }
.billing-intro { text-align:center; margin:0 auto 42px; }
.billing-intro .product-brand { justify-content:center; }
.billing-intro h1 { margin:18px 0 12px; font-size:clamp(34px,5vw,58px); line-height:1.12; letter-spacing:-.055em; }
.billing-intro h1 em { color:var(--accent); font-style:normal; }
.billing-intro p,.billing-tagline,.billing-privacy p { color:var(--muted); }
.billing-grid { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:20px; }
.billing-plan { display:flex; flex-direction:column; background:var(--surface); border:1px solid var(--line-strong); border-radius:20px; padding:28px; }
.billing-featured { border:2px solid var(--accent); padding:27px; background:color-mix(in srgb,var(--surface) 89%,var(--violet-500)); box-shadow:0 14px 40px var(--glow); }
.billing-plan h2 { font-size:25px; line-height:1.25; margin:0 0 6px; }
.billing-featured h2 { color:var(--accent); }
.billing-tagline { font-size:14px; min-height:46px; margin:0; }
.billing-price { display:flex; align-items:baseline; gap:8px; margin:10px 0 22px; }
.billing-price strong { font-size:50px; line-height:1; letter-spacing:-.06em; }
.billing-price span { font-size:14px; color:var(--muted); }
.billing-cta { width:100%; justify-content:center; min-height:44px; text-align:center; }
.billing-cta:disabled,.billing-subscription button:disabled { cursor:not-allowed; }
.billing-entitlements { margin-top:24px; padding-top:22px; border-top:1px solid var(--line); }
.billing-entitlements h3 { font-size:13px; font-weight:650; margin:0 0 16px; color:var(--muted-strong); }
.billing-entitlements ul { list-style:none; margin:0; padding:0; display:grid; gap:13px; }
.billing-entitlements li { display:flex; align-items:baseline; gap:10px; font-size:14px; }
.billing-entitlements li::before { content:"✓"; font-weight:700; color:var(--accent); flex:none; }
.billing-privacy { text-align:center; margin:40px 0 20px; }
.billing-privacy strong { color:var(--accent); }
.billing-privacy p { margin:5px 0; font-size:14px; }
.billing-preview-note { font-size:12px; color:var(--muted); text-align:center; }
.billing-install-trial { max-width:620px; margin:16px auto 0; }
.billing-install-free { text-align:center; font-size:13px; color:var(--muted); }
.billing-trial-offer { display:flex; align-items:center; gap:16px; padding:20px; border:1px solid var(--line-strong); border-radius:16px; background:var(--accent-soft); }
.billing-trial-offer svg { color:var(--accent); flex:none; }
.billing-trial-offer h2 { color:var(--accent); font-size:16px; margin:0 0 4px; }
.billing-trial-offer p { color:var(--muted); font-size:14px; margin:0; }
.crx-wizard[data-state="unsupported"] + .billing-install-trial { display:none; }
.billing-subscription-head { display:flex; align-items:center; justify-content:space-between; gap:16px; flex-wrap:wrap; padding-bottom:20px; margin-bottom:20px; border-bottom:1px solid var(--line); }
.billing-subscription-head h2 { color:var(--accent); font-size:24px; margin:3px 0; }
.billing-subscription-head p { color:var(--muted); margin:0; font-size:13px; }
.billing-usage { margin:20px 0; }
.billing-usage div { display:flex; justify-content:space-between; gap:8px; font-size:14px; }
.billing-usage progress { display:block; width:100%; margin:8px 0; height:8px; appearance:none; border:0; border-radius:999px; overflow:hidden; background:var(--surface-raised); }
.billing-usage progress::-webkit-progress-bar { background:var(--surface-raised); }
.billing-usage progress::-webkit-progress-value { background:var(--accent); border-radius:999px; }
.billing-usage progress::-moz-progress-bar { background:var(--accent); border-radius:999px; }
.billing-device-placeholder { color:var(--muted); cursor:default; }
@media(max-width:900px) { .billing-plan { padding:20px; } .billing-featured { padding:19px; } .billing-grid { gap:12px; } }
@media(max-width:700px) { .billing-grid { grid-template-columns:1fr; max-width:440px; margin:auto; } .billing-tagline { min-height:0; } .billing-page { padding-block:32px; } .billing-intro { margin-bottom:28px; } }
.nav-pricing { white-space:nowrap; }
.nav-pricing[aria-current="page"] { color:var(--accent); }
`;
