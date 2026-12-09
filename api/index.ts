import { createLockApp } from '../src/server/createLockApp';

const app = createLockApp({ enableBackgroundTimers: false });

export default app;
