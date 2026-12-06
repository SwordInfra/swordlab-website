// A persisted v2 session used by API-specific tests. Admission itself is
// independently exercised through real PKCE in orna-online-leases.test.mjs.
import {digest} from '../src/shared/auth/extension.mjs';
export async function seedDevice(db,token,clientId,userId,expires){
 const now=Date.now(),id=crypto.randomUUID();
 await db.prepare('INSERT INTO orna_device_session(id,user_id,client_id,refresh_hash,access_hash,access_expires_at,created_at,lease_expires_at,last_active_at) VALUES (?,?,?,?,?,?,?,?,?)')
   .bind(id,userId,clientId,await digest(crypto.randomUUID()),await digest(token),expires,now,now+180000,now).run();
 return id;
}
