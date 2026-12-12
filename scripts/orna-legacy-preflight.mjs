// Read-only #211 preflight. No write mode, no R2 requests, no identifiers in output.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {pathToFileURL,fileURLToPath} from 'node:url';

const run=promisify(execFile);
const count=predicate=>'COALESCE(SUM(CASE WHEN '+predicate+' THEN 1 ELSE 0 END),0)';
const knownKinds=['orna_settings','orna_library_state','orna_library','orna_progress','orna_pdf_storage','orna_pdf_metadata','orna_pdf_objects','orna_cover_objects'];
const conflict=table=>"kind='"+table+"' AND EXISTS (SELECT 1 FROM "+table+" live WHERE live.user_id=s.user_id AND live.record_key=s.row_key)";
const objectConflict=table=>"kind='"+table+"' AND EXISTS (SELECT 1 FROM "+table+" live WHERE live.object_key=s.row_key)";
const definitions={
  retention:{
    from:'orna_cloud_retention',order:'user_id',columns:'dataset_epoch,records_delete_at,lost_at,expired_at',
    fields:{epochs:count('dataset_epoch IS NOT NULL'),scheduled_dates:count('records_delete_at IS NOT NULL'),
      loss_dates:count('lost_at IS NOT NULL'),expired_dates:count('expired_at IS NOT NULL')}
  },
  datasets:{
    from:'orna_expired_cloud_datasets',order:'user_id,replacement_epoch',columns:'storage_bytes',
    fields:{storage_bytes:'COALESCE(SUM(storage_bytes),0)'}
  },
  archive:{
    from:'orna_expired_cloud_rows',order:'user_id,replacement_epoch,kind,row_key',columns:'user_id,kind,row_key',
    fields:{
      library:count("kind='orna_library'"),progress:count("kind='orna_progress'"),
      pdf_storage:count("kind='orna_pdf_storage'"),pdf_metadata:count("kind='orna_pdf_metadata'"),
      pdf_objects:count("kind='orna_pdf_objects'"),cover_objects:count("kind='orna_cover_objects'"),
      settings:count("kind='orna_settings'"),library_state:count("kind='orna_library_state'"),
      unknown_kind:count('kind NOT IN ('+knownKinds.map(k=>"'"+k+"'").join(',')+')'),
      live_record_conflicts:count(['orna_library','orna_progress','orna_pdf_storage','orna_pdf_metadata'].map(t=>'('+conflict(t)+')').join(' OR ')),
      object_key_conflicts:count(['orna_pdf_objects','orna_cover_objects'].map(t=>'('+objectConflict(t)+')').join(' OR '))
    }
  }
};

export async function inspectLegacyRetention({query,limit=500}){
  if(!Number.isSafeInteger(limit)||limit<1||limit>1000)throw Error('invalid inventory limit');
  const report={complete:true,limit};
  for(const [name,d] of Object.entries(definitions)){
    const sql='WITH sample AS MATERIALIZED (SELECT '+d.columns+' FROM '+d.from+' ORDER BY '+d.order+' LIMIT ?), '
      +'bounded AS MATERIALIZED (SELECT * FROM sample LIMIT ?) '
      +'SELECT (SELECT COUNT(*) FROM sample) AS seen,COUNT(*) AS rows,'
      +Object.entries(d.fields).map(([key,value])=>value+' AS '+key).join(',')
      +' FROM bounded s';
    const result=await query(sql,[limit+1,limit]);
    if(!Array.isArray(result)||result.length!==1)throw Error('invalid inventory result');
    const row=result[0],fields=['rows',...Object.keys(d.fields)];
    for(const key of ['seen',...fields])if(!Number.isSafeInteger(row[key])||row[key]<0)throw Error('invalid inventory result');
    if(row.seen>limit+1||row.rows!==Math.min(row.seen,limit))throw Error('invalid inventory result');
    if(row.seen>limit)report.complete=false;
    report[name]=Object.fromEntries(fields.map(key=>[key,row[key]]));
  }
  return report;
}

async function main(){
  // Require an explicit remote flag. Use Wrangler's normal authentication
  // (no credentials in arguments), and only submit fixed aggregate SELECTs.
  if(process.argv.slice(2).join(' ')!=='--remote')throw Error('Usage: node scripts/orna-legacy-preflight.mjs --remote');
  const root=fileURLToPath(new URL('../',import.meta.url));
  const wrangler=fileURLToPath(new URL('../node_modules/wrangler/bin/wrangler.js',import.meta.url));
  const query=async(sql,params)=>{
    // The only parameters are validated integer limits, not user data.
    let i=0;
    const command=sql.replace(/\?/g,()=>String(params[i++]));
    try{
      const {stdout}=await run(process.execPath,[wrangler,'d1','execute','AUTH_DB','--remote','--json','--command',command],
        {cwd:root,timeout:60000,maxBuffer:1024*1024});
      const result=JSON.parse(stdout);
      if(!Array.isArray(result)||result.length!==1||result[0].success!==true)throw Error('query rejected');
      return result[0].results;
    }catch{throw Error('Read-only D1 inventory failed; verify Wrangler authorization and migrations. No recovery or deletion was attempted.');}
  };
  const report=await inspectLegacyRetention({query});
  console.log(JSON.stringify(report,null,2));
  if(!report.complete)process.exitCode=2;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
  main().catch(error=>{console.error(error.message);process.exitCode=1;});
