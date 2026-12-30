// Compatibility entry for existing library-client checkouts. There is only one inliner.
import('../scripts/build.mjs').catch(error=>{ console.error(error);process.exitCode=1; });
