import {readingSnapshot} from './reading-reset.mjs';

const json=(body,status=200)=>Response.json(body,{status,headers:{
  'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'
}});
const validKey=key=>typeof key==='string'&&/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(key);

// Before confirmation the share extension sends only account-scoped keys.
// Try the exact webpage before the PDF key that omits the URL fragment.
function candidates(input){
  if(input?.view!=='share'||Array.isArray(input))return null;
  const fields=Object.keys(input);
  if(fields.length===2&&fields.includes('local_key')&&validKey(input.local_key))
    return [['local_pdf',input.local_key]];
  if(fields.length===3&&fields.includes('web_key')&&fields.includes('pdf_key')&&
    validKey(input.web_key)&&validKey(input.pdf_key))
    return [['web',input.web_key],['online_pdf',input.pdf_key]];
  return null;
}

export async function listShareShelves(db,userId,grant,input){
  const targets=candidates(input);
  if(!targets)return json({error:'invalid_request'},400);

  // A category contributes its name, records contribute the count for that
  // same ID. An empty category has count 0. Missing/deleted IDs have no name.
  const counts=db.prepare(`SELECT
      COALESCE(json_extract(payload,'$.id'),json_extract(payload,'$.category_id')) AS id,
      MAX(json_extract(payload,'$.name')) AS name,
      SUM(json_extract(payload,'$.kind')='record') AS count
    FROM orna_library WHERE user_id=? AND payload IS NOT NULL
    GROUP BY id ORDER BY name COLLATE NOCASE,id`).bind(userId);
  const matches=targets.map(([source,key])=>db.prepare(`SELECT record_key AS key,
      json_extract(payload,'$.title') AS title,
      json_extract(payload,'$.category_id') AS category_id,
      json_extract(payload,'$.created_at') AS created_at
    FROM orna_library WHERE user_id=? AND record_key=? AND json_extract(payload,'$.kind')='record'
      AND json_extract(payload,'$.source')=?`).bind(userId,key,source));
  const [groups,...records]=await readingSnapshot(db,userId,grant.reset_version,[counts,...matches]);
  const uncategorized={id:null,name:'未分类',count:0};
  const shelves=[uncategorized];
  for(const group of groups.results){
    if(group.name===null)uncategorized.count+=group.count;
    else shelves.push(group);
  }
  // Preserve the actual category_id for the move precondition, even if the
  // category has been removed and its count appears under uncategorized.
  const existing=records.find(row=>row.results.length)?.results[0]??null;
  return json({reset_version:grant.reset_version,shelves,existing});
}
