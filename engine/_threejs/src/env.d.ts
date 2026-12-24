/** Constants the build fills in (vite.config.ts). */
declare const MODULES: Record<
  'save' | 'settings' | 'quality' | 'text' | 'touch' | 'gamepad' | 'audio' | 'post' | 'bvh' | 'physics' | 'nav' | 'stream',
  boolean
>;
/** The same as one object, for the studio's door. */
declare const MODULES_ON: Record<string, boolean>;
declare const STUDIO_BRIDGE: boolean;
