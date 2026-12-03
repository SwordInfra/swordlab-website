// A completed experiment does not imply a working production mechanism.
export function qualifySilentRefresh({policyReady,sameProcessAndTabs,newPages,newTargets,invocation,alreadyReady}){
 const qualified=policyReady&&sameProcessAndTabs&&newPages.length===0&&newTargets.length===0&&(!invocation||(!invocation.error&&[0,24].includes(invocation.status)));
 return {qualified,attribution:alreadyReady?'registry-write':'candidate-or-delayed-registry'};
}
