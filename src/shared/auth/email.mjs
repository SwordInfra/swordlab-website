const escape = value => String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const productURL='https://swordlab.dev/products/orna/';
export const brandLogoURL='https://assets.swordlab.dev/swordlab-email.png';
const copy = {
  ornaInvite: {
    subject:'Your invitation to Orna',
    eyebrow:'ORNA · EARLY ACCESS',
    title:'You’re invited to Orna.',
    description:'Thank you for joining our waitlist. Activate Orna and enjoy 7 days of Orna Pro, free of charge.',
    action:'Activate Orna',
    note:'Your invitation is valid for 7 days. If you did not join the waitlist, you can ignore this email.'
  },
  invite: {
    subject:'Your invitation to Orna',
    eyebrow:'ORNA · EARLY ACCESS',
    title:'You’re invited to Orna.',
    description:'Thank you for joining our waitlist. Create your SwordLab account and enjoy 7 days of Orna Pro, free of charge.',
    action:'Create account',
    note:'Your invitation is valid for 7 days. If you did not join the waitlist, you can ignore this email.'
  },
  verify: {
    subject:'Welcome to SwordLab — verify your email',
    eyebrow:'ONE ACCOUNT · SWORDLAB',
    title:'Your account starts here.',
    description:'Verify your email to activate your SwordLab account.',
    action:'Verify email',
    note:'This link expires in one hour. If you did not sign up, ignore this email.'
  },
  reset: {
    subject:'Reset your SwordLab password',
    eyebrow:'ACCOUNT SECURITY',
    title:'Reset your password.',
    description:'Choose a new password for your SwordLab account.',
    action:'Reset password',
    note:'This link expires in one hour. If you did not request it, ignore this email.'
  },
  welcome: {
    subject:'Welcome to SwordLab',
    eyebrow:'YOUR ACCOUNT IS READY',
    title:'Welcome to SwordLab.',
    description:'Your email is verified. One account opens the door to all SwordLab products.',
    action:'Visit your account',
    note:'Thank you for being part of our journey.'
  }
};

export function accountEmail(kind, url='https://swordlab.dev/account/') {
  const {subject,eyebrow,title,description,action,note}=copy[kind];
  const welcome=kind==='welcome';
  const html=`<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${subject}</title></head>
<body style="margin:0;padding:0;background:#f8f5fc;color:#30243f;font-family:Arial,Helvetica,sans-serif;">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" bgcolor="#f8f5fc" style="width:100%;background:#f8f5fc;">
  <tr><td align="center" style="padding:32px 12px;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:540px;">
      <tr><td align="center" style="padding:0 0 22px;">
        <table id="email-brand" role="presentation" cellspacing="0" cellpadding="0" align="center"><tr>
          <td valign="middle" style="padding-right:9px;"><img src="${brandLogoURL}" alt="SwordLab" width="42" height="42" style="display:block;width:42px;height:42px;border:0;"></td>
          <td valign="middle" style="font-size:27px;line-height:1.2;font-weight:700;letter-spacing:-1px;color:#30243f;white-space:nowrap;"><span style="color:#7541bb;">Sword</span>Lab</td>
        </tr></table>
      </td></tr>
      <tr><td bgcolor="#ffffff" style="background:#ffffff;border:1px solid #e5d8f5;border-top:4px solid #8d53d6;border-radius:16px;padding:32px 26px;text-align:center;">
        <p style="margin:0 0 15px;color:#7541bb;font-size:11px;font-weight:700;letter-spacing:1.6px;">${eyebrow}</p>
        <h1 style="margin:0 0 16px;font-size:30px;line-height:1.18;letter-spacing:-1px;color:#30243f;">${title}</h1>
        <p style="margin:0 0 26px;font-size:16px;line-height:1.65;color:#6d5f7f;">${description}</p>
        ${welcome?`<p id="welcome-product" style="margin:0 0 26px;font-size:15px;line-height:1.65;color:#6d5f7f;"><a href="${productURL}" style="font-weight:700;color:#6934b5;text-decoration:underline;">Orna</a> is our first product — a simple yet powerful browser-native reader. Save webpages and PDFs, and pick up where you left off.</p>`:''}
        <table role="presentation" cellspacing="0" cellpadding="0" align="center"><tr><td bgcolor="#7541bb" style="background:#7541bb;border-radius:8px;mso-padding-alt:14px 24px;">
          <a href="${escape(url)}" style="display:inline-block;padding:14px 24px;font-size:15px;line-height:20px;font-weight:700;color:#ffffff;text-decoration:none;">${action} &rarr;</a>
        </td></tr></table>
        <p style="margin:26px 0 0;font-size:13px;line-height:1.65;color:#6d5f7f;">${note}</p>
      </td></tr>
      <tr><td align="center" style="padding:22px 10px 0;font-size:12px;line-height:1.6;color:#6d5f7f;">
        <p style="margin:0 0 6px;font-weight:700;">Software, designed with humanity.</p>
        <a href="https://swordlab.dev/" style="color:#7541bb;text-decoration:underline;">swordlab.dev</a>
      </td></tr>
    </table>
  </td></tr>
</table>
</body>
</html>`;
  const text=[title,description,action+': '+url,...(welcome?['Orna is our first product — a simple yet powerful browser-native reader. Save webpages and PDFs, and pick up where you left off.\n'+productURL]:[]),note,'SwordLab\nSoftware, designed with humanity.\nhttps://swordlab.dev/'].join('\n\n');
  return {subject,html,text};
}

export async function sendAccountEmail(env, to, kind, url) {
  if (!env.EMAIL?.send) throw new Error('Email unavailable');
  try {
    await env.EMAIL.send({from:{email:'accounts@swordlab.dev',name:'SwordLab'},replyTo:'contact@swordlab.dev',to,...accountEmail(kind,url)});
  } catch (error) {
    // Provider errors may contain recipients or message contents. Never log them raw.
    const code=String(error?.code??'');
    console.error('Account email failed', {kind,code:/^[A-Z0-9_-]{1,64}$/i.test(code)?code:'unknown'});
    throw new Error('Account email delivery unavailable');
  }
}
