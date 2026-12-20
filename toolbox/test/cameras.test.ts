import assert from "node:assert/strict";
import { test } from "node:test";
import { cameraChoices } from "../src/cameras.ts";

const cam = (deviceId: string, label: string, kind = "videoinput") => ({ deviceId, label, kind });

test("cameras are listed by name, without USB numbers, microphones or unreadable ones", () => {
  const list = cameraChoices([cam("a", "FaceTime HD Camera (3A71:F4B5)"), cam("m", "Microphone", "audioinput"), cam("b", "My iPhone Camera"), cam("c", "")]);
  assert.deepEqual(list, [{ id: "a", label: "FaceTime HD Camera" }, { id: "b", label: "My iPhone Camera" }]);
});

test("two cameras with one name can be told apart", () => {
  assert.deepEqual(cameraChoices([cam("a", "Cam Link (0fd9:0066)"), cam("b", "Cam Link (0fd9:0066)")]).map((c) => c.label), ["Cam Link", "Cam Link (2)"]);
});
