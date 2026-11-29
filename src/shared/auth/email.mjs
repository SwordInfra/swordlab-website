const escape = value => String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function accountEmail(kind, url='https://swordlab.dev/account/') {
  const copy = {
    verify: ['Welcome to SwordLab — verify your email','Your account starts here','Verify your email to activate your SwordLab account.','Verify email','This link expires in one hour. If you did not sign up, ignore this email.'],
    reset: ['Reset your SwordLab password','Reset your password','Choose a new password for your SwordLab account.','Reset password','This link expires in one hour. If you did not request it, ignore this email.'],
    welcome: ['Welcome to SwordLab','Welcome to SwordLab','Your email is verified. One account for SwordLab products, starting with WebLibrary.','Visit your account','Your reading records remain on your device.']
  }[kind];
  const [subject,title,description,action,note]=copy;
  const html=`<!doctype html><html lang="en"><body style="margin:0;background:#f8f5fc;font:16px Arial,sans-serif;color:#30243f"><table role="presentation" width="100%"><tr><td align="center" style="padding:36px 16px"><table role="presentation" width="100%" style="max-width:520px;background:#fff;border:1px solid #ded5ed;border-top:4px solid #8648cf"><tr><td style="padding:28px"><div style="font-size:24px;font-weight:bold;color:#7541bb">SwordLab</div><h1 style="font-size:27px">${title}</h1><p style="line-height:1.6">${description}</p><p><a href="${escape(url)}" style="display:inline-block;background:#7840c0;color:#fff;padding:14px 22px;text-decoration:none;border-radius:6px">${action}</a></p><p style="font-size:13px;line-height:1.6;color:#6d5f7f">${note}</p><hr style="border:0;border-top:1px solid #ded5ed"><small>Software, designed with humanity.</small></td></tr></table></td></tr></table></body></html>`;
  return {subject,html,text:`${title}\n\n${description}\n${url}\n\n${note}\n\nSwordLab`};
}
export async function sendAccountEmail(env, to, kind, url) {
  if (!env.EMAIL?.send) throw new Error('Email unavailable');
  await env.EMAIL.send({from:{email:'verify@swordlab.dev',name:'SwordLab'},to,...accountEmail(kind,url)});
}
