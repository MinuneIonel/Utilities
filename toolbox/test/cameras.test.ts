import assert from "node:assert/strict";
import { test } from "node:test";
import { deviceChoices } from "../src/cameras.ts";

const cam = (deviceId: string, label: string, kind = "videoinput") => ({ deviceId, label, kind });

test("cameras are listed by name, without USB numbers, microphones or unreadable ones", () => {
  const list = deviceChoices([cam("a", "FaceTime HD Camera (3A71:F4B5)"), cam("m", "Microphone", "audioinput"), cam("b", "My iPhone Camera"), cam("c", "")], "camera");
  assert.deepEqual(list, [{ id: "a", label: "FaceTime HD Camera" }, { id: "b", label: "My iPhone Camera" }]);
});

test("two cameras with one name can be told apart", () => {
  assert.deepEqual(deviceChoices([cam("a", "Cam Link (0fd9:0066)"), cam("b", "Cam Link (0fd9:0066)")], "camera").map((c) => c.label), ["Cam Link", "Cam Link (2)"]);
});

test("the system's default microphone isn't listed twice", () => {
  const mics = [cam("default", "Default - MacBook Pro Microphone (Built-in)", "audioinput"), cam("x", "MacBook Pro Microphone (Built-in)", "audioinput"), cam("y", "USB Mic (0d8c:0014)", "audioinput"), cam("a", "FaceTime HD Camera")];
  assert.deepEqual(deviceChoices(mics, "microphone").map((c) => c.label), ["MacBook Pro Microphone (Built-in)", "USB Mic"]);
});
