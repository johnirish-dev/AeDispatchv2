// npm run officer -- add --username maria --town Daraga [--name "Health Officer"]
// npm run officer -- password --username maria        (also switches a disabled account on)
// npm run officer -- town --username maria --town "City of Legazpi"
// npm run officer -- disable --username maria

import { addOfficer, disableOfficer, resetPassword, setOfficerTown } from "../services/accounts";
import { askNewPassword, database, parseArgs, run } from "./common";

run(async () => {
  const { action, options } = parseArgs(process.argv.slice(2));
  const { username = "", town = "", name } = options;
  if (!["add", "password", "town", "disable"].includes(action) || username === "") {
    throw new Error("Use: npm run officer -- add|password|town|disable --username NAME [--town TOWN] [--name DISPLAY]");
  }
  const db = database();
  if (action === "add") {
    addOfficer(db, { username, town, displayName: name, password: await askNewPassword() });
    console.log(`Added the officer "${username}".`);
  } else if (action === "password") {
    resetPassword(db, username, await askNewPassword());
    console.log(`Changed the password of "${username}".`);
  } else if (action === "town") {
    console.log(`"${username}" now sees ${setOfficerTown(db, username, town).name}.`);
  } else {
    disableOfficer(db, username);
    console.log(`Disabled "${username}".`);
  }
});
