// Limit stored avatars to small, inline raster thumbnails. Never fetch user URLs.
export const PROFILE_BODY_LIMIT = 72 * 1024;
function validAvatar(image) {
  if (image === null) return true;
  if (typeof image !== 'string' || image.length > 64 * 1024) return false;
  const match = /^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/.exec(image);
  if (!match) return false;
  let bytes;
  try { bytes=atob(match[1]); } catch { return false; }
  const at=i=>bytes.charCodeAt(i);
  if (at(0)!==255 || at(1)!==216 || at(bytes.length-2)!==255 || at(bytes.length-1)!==217) return false;
  // Check frame dimensions before the compressed pixel data.
  for (let i=2;i+8<bytes.length;) {
    if (at(i++)!==255) return false;
    while (at(i)===255) i++;
    const marker=at(i++), length=at(i)*256+at(i+1);
    if (length<2 || i+length>bytes.length) return false;
    if ([192,193,194].includes(marker)) {
      const height=at(i+3)*256+at(i+4), width=at(i+5)*256+at(i+6);
      return length>=8 && height>0 && width>0 && height<=256 && width<=256;
    }
    if (marker===218 || marker===217) return false;
    i+=length;
  }
  return false;
}
export function profilePatch(body) {
  const keys=Object.keys(body);
  if (!keys.length || keys.some(k=>k!=='name'&&k!=='image')) return null;
  const result={};
  if (Object.hasOwn(body,'name')) {
    if (typeof body.name!=='string' || body.name.trim().length<2 || body.name.trim().length>64) return null;
    result.name=body.name.trim();
  }
  if (Object.hasOwn(body,'image')) {
    if (!validAvatar(body.image)) return null;
    result.image=body.image;
  }
  return result;
}
export function passwordPatch(body) {
  if (Object.keys(body).some(k=>k!=='currentPassword'&&k!=='newPassword')) return null;
  const {currentPassword,newPassword}=body;
  if(typeof currentPassword!=='string'||!currentPassword.length||currentPassword.length>128||typeof newPassword!=='string'||newPassword.length<12||newPassword.length>128||newPassword===currentPassword)return null;
  return {currentPassword,newPassword,revokeOtherSessions:true};
}
