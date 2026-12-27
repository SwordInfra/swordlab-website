import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
const assets=new URL('../public/assets/',import.meta.url);
const read=name=>readFile(new URL(name,assets),'utf8');
test('four locale catalogs and browser fallback use stable preferences and interpolation',async()=>{
  const values=new Map();
  const context={navigator:{languages:['fr-FR','ja-JP']},localStorage:{getItem:key=>values.get(key),setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key)}};
  runInNewContext(await read('site-i18n-catalog.js'),context);
  runInNewContext(await read('site-i18n.js'),context);
  const i=context.SwordLabI18n;
  assert.equal(i.locale,'ja');
  assert.equal(i.resolveLocale(['zh-Hant-HK']),'zh-TW');
  assert.equal(i.resolveLocale(['zh-SG']),'zh-CN');
  assert.equal(i.resolveLocale(['fr-FR']),'en');
  assert.equal(i.t('Sign in'),'サインイン');
  assert.equal(i.t('Account: {0}','<reader>'),'アカウント：<reader>');
  i.setPreference('zh-TW');
  assert.equal(i.locale,'zh-TW');
  assert.equal(i.t('Sign in'),'登入');
  assert.equal(i.t('Not a translation key'),'Not a translation key');
  i.setPreference('zh-CN');
  assert.equal(i.t('Sign in'),'登录');
  i.setPreference('en');
  assert.equal(i.t('Sign in'),'Sign in');
  i.setPreference('auto');
  assert.equal(i.locale,'ja');
});
test('all public product and account pages use the shared locale bootstrap',async()=>{
  for(const page of ['index.html','products/orna/index.html','products/orna/download/index.html','products/orna/documentation/index.html','products/orna/pricing/index.html','console/orna/subscription/index.html','console/orna/devices/index.html','console/orna/authorizations/index.html','console/orna/data/index.html','account/index.html','console/index.html','console/orna/index.html','privacy/index.html']){
    const html=await readFile(new URL('../public/'+page,import.meta.url),'utf8');
    assert.match(html,/<script src="\/assets\/site-i18n-catalog.js"><\/script>/);
    assert.match(html,/<script src="\/assets\/site-i18n.js"><\/script>/);
    assert.match(html,/<script src="\/assets\/site-i18n-page.js"><\/script>/);
  }
});
test('all translated catalogs cover the same strings and preserve placeholders',async()=>{
  const context={};runInNewContext(await read('site-i18n-catalog.js'),context);
  const catalogs=context.SwordLabTranslations;
  const keys=Object.keys(catalogs['zh-CN']).sort();
  const placeholders=s=>[...s.matchAll(/\{\d+\}/g)].map(m=>m[0]).sort();
  for(const lang of ['zh-CN','zh-TW','ja']){
    assert.deepEqual(Object.keys(catalogs[lang]).sort(),keys);
    for(const key of keys){assert.ok(catalogs[lang][key],lang+': '+key);assert.deepEqual(placeholders(catalogs[lang][key]),placeholders(key),lang+': '+key);}
  }
});
test('changing language updates existing bound state without replacing user content',async()=>{
  const context={navigator:{language:'en'},document:{documentElement:{lang:'',dataset:{}}}};
  runInNewContext(await read('site-i18n-catalog.js'),context);
  runInNewContext(await read('site-i18n.js'),context);
  const i=context.SwordLabI18n, status={isConnected:true}, user={textContent:'user@example.com'}, rich={isConnected:true,replaceChildren(...children){this.children=children;}};
  i.bindText(status,'Saving…');i.bindRichText(rich,'Check {0} for your verification link. It expires in one hour.',user);
  i.setPreference('ja');assert.equal(status.textContent,'保存中…');assert.equal(context.document.documentElement.lang,'ja');assert.equal(rich.children[1],user);
  i.setPreference('zh-TW');assert.equal(status.textContent,'正在儲存…');assert.equal(rich.children[1],user);assert.equal(user.textContent,'user@example.com');
  i.setPreference('en');assert.equal(status.textContent,'Saving…');
});

test('Chinese brand phrases are continuous, natural, and use Chinese punctuation',async()=>{
  const context={};runInNewContext(await read('site-i18n-catalog.js'),context);
  const c=context.SwordLabTranslations;
  for(const lang of ['zh-CN','zh-TW']){
    assert.equal(c[lang]['Every page.']+c[lang]['Remembered.'],lang==='zh-CN'?'每一页，皆有迹可循':'每一頁，皆有跡可循');
    assert.equal(c[lang]['.'],'。');
    for(const key of ['Your browser.','Privacy comes first.','Across devices.'])assert.match(c[lang][key],/，$/);
    for(const value of Object.values(c[lang]))assert.doesNotMatch(value,/\uFFFD|。 +[\u3400-\u9fff]/);
  }
  for(const catalog of Object.values(c))assert.ok(!Object.hasOwn(catalog,'Store links will be added when available.'));
});

test('removed promotional copy is absent from every locale catalog',async()=>{
  const context={};runInNewContext(await read('site-i18n-catalog.js'),context);
  for(const catalog of Object.values(context.SwordLabTranslations)){
    for(const key of ['Save webpages and PDFs. Keep your progress. Read on your terms.','Orna Cloud available','Illustrative previews · Orna Cloud is available. Google Drive and Evernote are planned.'])assert.ok(!Object.hasOwn(catalog,key));
  }
});

test('every canonical privacy paragraph has complete translations',async()=>{
  const context={};runInNewContext(await read('site-i18n-catalog.js'),context);
  const html=await readFile(new URL('../public/privacy/index.html',import.meta.url),'utf8');
  const section=html.match(/<section id="privacy-policy">([\s\S]*?)<\/section>/)[1];
  const keys=[...section.matchAll(/<(?:h2|p)>([^<>]+)<\/(?:h2|p)>/g)].map(m=>m[1].trim());
  const original=await readFile(new URL('../public/privacy/en/index.html',import.meta.url),'utf8');
  assert.equal(section,original.match(/<section id="privacy-policy">([\s\S]*?)<\/section>/)[1]);
  assert.deepEqual([...section.matchAll(/<h2>([^<]+)<\/h2>/g)].map(m=>m[1]),[
    'Data processing','Cover generation and network requests','Storage, sharing and deletion','Payments and subscriptions','Contact'
  ]);
  assert.ok(keys.length>=13);
  for(const locale of ['zh-CN','zh-TW','ja']){
    const catalog=context.SwordLabTranslations[locale];
    for(const key of keys)assert.ok(catalog[key]&&catalog[key]!==key,locale+': '+key);
    assert.ok(catalog['Translations of this Privacy Policy are provided for reference only. In the event of any inconsistency or ambiguity between a translation and the English original, the English original shall prevail.']);
    assert.ok(catalog['View the English original']);
    assert.ok(!Object.hasOwn(catalog,'The English version is authoritative.'));
    assert.ok(catalog['For account deletion or privacy questions, contact SwordLab:']);
  }
});

test('Reader shares a localized model and key between translation and AI Chat',async()=>{
  const context={};
  runInNewContext(await read('site-i18n-catalog.js'),context);
  const html=await readFile(new URL('../public/console/orna/reading/index.html',import.meta.url),'utf8');
  const card=html.match(/<section id="ai-model"[\s\S]+?<\/section>/)?.[0];
  assert.match(card,/id="translation-config"/,'existing Reader links still point to the model card');
  assert.equal(card.match(/<form /g)?.length,1);
  assert.match(card,/>AI model<\/h2>/);
  const usage=card.match(/<small[^>]*>([^<]*AI Chat[^<]*)<\/small>/)?.[1];
  assert.match(usage,/translation/i);
  const labels=['AI model','About the AI model','Provider','Model','Save','Show API key','Hide API key'];
  const catalog=context.SwordLabTranslations;
  assert.deepEqual(labels.map(label=>catalog['zh-CN'][label]),['AI 模型','关于 AI 模型','服务商','模型','保存','显示 API Key','隐藏 API Key']);
  for(const locale of ['zh-CN','zh-TW','ja']){
    assert.match(catalog[locale][usage],/AI Chat/);
    for(const label of labels)assert.ok(catalog[locale][label]&&catalog[locale][label]!==label,locale+' '+label);
  }
});
test('the Privacy Policy covers AI Chat context, translation and shared key storage',async()=>{
  const html=await readFile(new URL('../public/privacy/index.html',import.meta.url),'utf8');
  assert.match(html,/SwordLab stores the key and selected model encrypted/);
  assert.match(html,/selected for translation directly to DeepSeek/);
  assert.match(html,/When you start AI Chat,.*PDF excerpts.*page numbers.*source link/);
  assert.match(html,/questions, quotes and relevant conversation history/);
  assert.match(html,/does not send the PDF file or local file path/);
  assert.match(html,/SwordLab does not receive or store.*chat history/);
});

test('Chinese studio slogan matches the approved brand copy',async()=>{
  const context={};runInNewContext(await read('site-i18n-catalog.js'),context);
  const c=context.SwordLabTranslations;
  assert.equal(c['zh-CN']['Software, designed with humanity.'],'以人为本，设计有温度的软件');
  assert.equal(c['zh-TW']['Software, designed with humanity.'],'以人為本，設計有溫度的軟體');
  assert.equal(c['zh-CN']['SwordLab - Software, designed with humanity'],'SwordLab — 以人为本，设计有温度的软件');
});

test('Japanese brand copy reads naturally and preserves the book title as the link',async()=>{
  const context={};runInNewContext(await read('site-i18n-catalog.js'),context);
  const ja=context.SwordLabTranslations.ja;
  assert.equal(ja['Software, designed with humanity.'],'人に寄り添う、温もりのあるソフトウェア');
  assert.equal(ja['Every page.']+ja['Remembered.'],'一ページずつ、記憶に刻む');
  assert.equal(ja['The Second Battle of Mag Tuired'],'『第二次マグ・トゥレドの戦い』');
  assert.equal(ja['Across devices.']+ja['Keep your place.'],'デバイスを越えて、読書の続きから。');
  assert.equal(ja['Orna.'],'Orna');
});

test('approved landing copy stays consistent across all four languages',async()=>{
  const context={};runInNewContext(await read('site-i18n-catalog.js'),context);
  const html=await readFile(new URL('../public/index.html',import.meta.url),'utf8');
  const rows=[
  [
    "Your reading space.",
    "自在的阅读",
    "自在的閱讀",
    "心地よい読書を"
  ],
  [
    "Privacy comes first.",
    "隐私始终优先，",
    "隱私始終優先，",
    "プライバシーを第一に、"
  ],
  [
    "You stay in control.",
    "数据由你掌握",
    "資料由你掌握",
    "データはあなたの手に"
  ],
  [
    "Across devices.",
    "跨越设备，",
    "跨越裝置，",
    "デバイスを越えて、"
  ],
  [
    "Keep your place.",
    "阅读不必重来",
    "閱讀不必重來",
    "読書の続きから。"
  ],
  [
    "Read without a separate app",
    "无需另装阅读器",
    "無需另裝閱讀器",
    "専用リーダーは不要"
  ],
  [
    "Open a PDF link or a local file in your browser and start reading in Orna Reader.",
    "在浏览器中打开 PDF 链接或本地文件，即可用 Orna Reader 阅读。",
    "在瀏覽器中開啟 PDF 連結或本機檔案，即可用 Orna Reader 閱讀。",
    "ブラウザーで PDF のリンクやローカルファイルを開くと、Orna Reader でそのまま読めます。"
  ],
  [
    "Read between the lines with AI",
    "AI 伴读，字里行间皆可问",
    "AI 伴讀，字裡行間皆可問",
    "AI と、行間まで読み解く"
  ],
  [
    "Read across languages. Explore what moves you with AI.",
    "消除跨语言阅读障碍，随时与AI共探精彩内容。",
    "消除跨語言閱讀障礙，隨時與 AI 共探精彩內容。",
    "言葉の壁を越えて、心ひかれる一節をいつでも AI とともに。"
  ],
  [
    "Translate",
    "翻译",
    "翻譯",
    "翻訳"
  ],
  [
    "Sign in and add your API key",
    "登录后使用自己的 API 密钥",
    "登入後使用自己的 API 金鑰",
    "ログイン後に自分の API キーを使用"
  ],
  [
    "Orna Reading Activity with recently read books, category shelves and reading overview",
    "Orna 阅读足迹，展示最近阅读、分类书架和阅读概览",
    "Orna 閱讀足跡，顯示最近閱讀、分類書架和閱讀概覽",
    "Orna の読書の記録。最近読んだ本、カテゴリー別の本棚、読書の概要を表示。"
  ],
  [
    "Save what matters to you",
    "收藏珍爱内容",
    "收藏珍愛內容",
    "大切なコンテンツを保存"
  ],
  [
    "Save the page you are reading straight from the toolbar by choosing a category and adding it with one click.",
    "从浏览器工具栏收藏正在阅读的页面，选择类别后即可一键收入阅读库。",
    "從瀏覽器工具列收藏正在閱讀的頁面，選擇類別後即可一鍵收入閱讀庫。",
    "ブラウザーのツールバーから、読んでいるページをカテゴリ別にワンクリックで保存できます。"
  ],
  [
    "Local storage by default",
    "默认本地存储",
    "預設本機儲存",
    "デフォルトで端末に保存"
  ],
  [
    "Your reading records stay in your browser by default and sync to the cloud only when you enable cloud sync.",
    "阅读记录默认保存在本地浏览器，只有在你主动开启云同步后才会同步至云端。",
    "閱讀記錄預設儲存在本機瀏覽器，只有在你主動開啟雲同步後才會同步至雲端。",
    "読書記録は既定でブラウザー内に保存され、クラウド同期を有効にしたときだけクラウドに同期されます。"
  ],
  [
    "Cloud sync is your choice",
    "云同步由你选择",
    "雲同步由你選擇",
    "クラウド同期はあなたの選択"
  ],
  [
    "Sync your library with Orna Cloud. PDF storage in Google Drive and Dropbox is planned.",
    "通过 Orna Cloud 同步阅读库。Google Drive 和 Dropbox 的 PDF 存储支持正在规划中。",
    "透過 Orna Cloud 同步閱讀庫。Google Drive 和 Dropbox 的 PDF 儲存支援正在規劃中。",
    "Orna Cloud でライブラリを同期できます。Google Drive と Dropbox への PDF 保存にも今後対応予定です。"
  ],
  [
    "Stay in control of your records",
    "阅读记录由你掌控",
    "閱讀記錄由你掌控",
    "読書記録はあなたの手に"
  ],
  [
    "Orna tracks only the items you explicitly save, without ads or analytics tracking, and lets you export or delete your reading records at any time.",
    "Orna 仅记录你主动收藏的内容，不投放广告或进行分析追踪，阅读记录可随时导出或删除。",
    "Orna 僅記錄你主動收藏的內容，不投放廣告或進行分析追蹤，閱讀記錄可隨時匯出或刪除。",
    "Orna は明示的に保存した項目のみを記録し、広告やアクセス解析による追跡を行わず、記録はいつでもエクスポートまたは削除できます。"
  ],
  [
    "Preserve your reading journey",
    "留住阅读的足迹",
    "留住閱讀的足跡",
    "読書の足跡を残す"
  ],
  [
    "With cloud sync enabled, resume from your saved PDF page on another supported device when the same document is accessible.",
    "开启云同步后，在其他受支持的设备上打开同一份 PDF，即可从已保存的页码继续阅读。",
    "開啟雲同步後，在其他受支援的裝置上開啟同一份 PDF，即可從已儲存的頁碼繼續閱讀。",
    "クラウド同期を有効にすれば、同じ PDF を開ける別の対応デバイスで、保存したページから読書を再開できます。"
  ],
  [
    "Seamless library sync",
    "阅读库无缝同步",
    "閱讀庫無縫同步",
    "ライブラリをシームレスに同期"
  ],
  [
    "With cloud sync enabled, keep saved links, categories and reading status consistent across your connected devices.",
    "开启云同步后，收藏的链接、类别和阅读状态将在已连接的设备间保持一致。",
    "開啟雲同步後，收藏的連結、類別和閱讀狀態將在已連線的裝置間保持一致。",
    "クラウド同期を有効にすれば、保存したリンクやカテゴリ、読書ステータスを接続したデバイス間で揃えられます。"
  ],
  [
    "Read freely offline",
    "离线阅读亦自如",
    "離線閱讀亦自如",
    "オフラインでも快適な読書を"
  ],
  [
    "Read accessible local files offline and reconnect to use cloud sync.",
    "离线时仍可阅读可访问的本地文件，重新联网后即可使用云同步。",
    "離線時仍可閱讀可存取的本機檔案，重新連線後即可使用雲同步。",
    "アクセスできるローカルファイルはオフラインでも読め、オンラインに戻ればクラウド同期も利用できます。"
  ],
  [
    "Your browser.",
    "熟悉的浏览器，",
    "熟悉的瀏覽器，",
    "いつものブラウザーで、"
  ]
];
  for(const [en,cn,tw,ja] of rows){
    assert.ok(html.includes(en),'Missing English copy: '+en);
    for(const [locale,value] of [['zh-CN',cn],['zh-TW',tw],['ja',ja]])assert.equal(context.SwordLabTranslations[locale][en],value,locale+': '+en);
  }
});

test('static subscription plan names are present in every translated catalog',async()=>{
  const context={};runInNewContext(await read('site-i18n-catalog.js'),context);
  const html=await readFile(new URL('../public/console/orna/subscription/index.html',import.meta.url),'utf8');
  for(const plan of ['Orna Free','Orna Plus','Orna Pro']){
    assert.ok(html.includes('<strong>'+plan+'</strong>'),plan);
    for(const locale of ['zh-CN','zh-TW','ja']){
      assert.equal(context.SwordLabTranslations[locale][plan],plan,locale+': '+plan);
    }
  }
});
