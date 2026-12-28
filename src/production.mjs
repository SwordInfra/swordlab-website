// Wrangler's build step supplies the public document templates.
import worker from './index.mjs';
import bundle from './console-bundle.mjs';
export default {...worker,fetch(request,env,ctx){return worker.fetch(request,env,ctx,bundle);}};
