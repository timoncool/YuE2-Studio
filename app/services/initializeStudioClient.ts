import { installApiBase, STUDIO_API_BLOCKED } from './apiBase';
import { startBridge } from './mcpBridge';
import { installExternalLinkHandler } from './externalLinks';

// The entry point imports this before App so no component or bridge uses the wrong listener.
installApiBase();
if (!STUDIO_API_BLOCKED) startBridge();
installExternalLinkHandler();
