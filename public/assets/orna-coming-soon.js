// Informational console pages. Preserve the normal verified-session boundary.
try {
  const response=await fetch('/api/auth/get-session',{credentials:'same-origin',cache:'no-store'});
  if(!response.ok||!(await response.json())?.user?.emailVerified)location.replace('/account/?product=orna');
}catch{location.replace('/account/?product=orna');}
