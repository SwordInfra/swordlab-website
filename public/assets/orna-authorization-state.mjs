const providers=['google_drive','dropbox'];
export function authorizationRows(data){
  if(typeof data?.can_authorize!=='boolean'||!Array.isArray(data.providers)||data.providers.length!==2||!Array.isArray(data.connections))throw Error('Invalid authorization state');
  return providers.map(provider=>{
    const configs=data.providers.filter(p=>p.provider===provider);
    if(configs.length!==1||typeof configs[0].configured!=='boolean')throw Error('Invalid authorization provider');
    const configured=configs[0].configured;
    const records=data.connections.filter(c=>c.provider===provider);
    const active=records.filter(c=>c.status==='connected');
    if(active.length>1||records.some(c=>!['connected','disconnected'].includes(c.status)||typeof c.display_identity!=='string'||!Number.isSafeInteger(c.version)||c.version<1||! /^[A-Za-z0-9_-]{43}$/.test(c.connection_id||'')))throw Error('Invalid connection');
    // The API lists the most recently updated historical identity first.
    const connection=active[0]||records[0]||null;
    const connected=!!active.length;
    return {provider,connection,connected,disabled:!configured||(!connected&&!data.can_authorize),
      action:connected?'Revoke access':connection?'Reconnect':'Connect account',
      status:connected?'Authorized':!configured?'Not yet available':connection?'Disconnected':'Not authorized'};
  });
}
const results=Object.freeze({
  connected:'Authorization successful.',cancelled:'Authorization cancelled.',failed:'Authorization failed. Please retry.',sign_in_required:'Sign in again to authorize.'
});
export const authorizationResult=result=>Object.hasOwn(results,result)?results[result]:null;
