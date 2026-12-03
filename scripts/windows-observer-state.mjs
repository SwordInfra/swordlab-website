// The browser chrome can be ready while about:blank has no accessibility
// document. Do not use renderer state as a prerequisite to navigation.
export function browserWindowReady(w){
 return Number.isInteger(w.handle)&&w.handle>0&&w.tabs.length>0&&w.profile.length>0&&w.addresses.length>0;
}
export function policyObserverReady(w){
 return browserWindowReady(w)&&w.addresses.some(a=>/^edge:\/\/policy\/?$/i.test(a))&&w.names.some(n=>/^Reload Policies$/i.test(n));
}
