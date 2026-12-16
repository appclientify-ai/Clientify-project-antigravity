import { syncExtensionBundles } from '../shared/extensionZipBuilder.js';

try {
  syncExtensionBundles({ quiet: false });
} catch (err) {
  console.error('❌ Failed to build verified Clientify Extension bundle:', err?.message || err);
  process.exit(1);
}
