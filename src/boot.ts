// The first script the town's page runs: load the sprites kept as PNG files,
// then start the app, which draws with them straight away.
import { loadPictures } from "./sprites";

loadPictures()
  .catch((e) => console.error(e))
  .then(() => import("./main"));
