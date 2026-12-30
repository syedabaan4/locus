/// <reference types="node" />
import { writeFileSync } from "node:fs";
import { FIXTURE_FILE, fixtureText } from "./lock-cases";

writeFileSync(FIXTURE_FILE, fixtureText());
console.log("Wrote lock-states.json");
