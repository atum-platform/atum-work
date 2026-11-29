import { describe, expect, it } from "vite-plus/test";

import {
  pickWorkGreeting,
  workGreeting,
  workGreetingOpening,
  workProjectFoldersOn,
} from "./workProjects.logic";

describe("Work projects", () => {
  it("groups the list by project in Work mode, and in Code mode only when Labs asks", () => {
    expect(workProjectFoldersOn(false, true, "work")).toBe(true);
    expect(workProjectFoldersOn(false, true, "code")).toBe(false);
    expect(workProjectFoldersOn(true, true, "code")).toBe(true);
    // A plain T3 build has no Work mode: only the Labs toggle counts.
    expect(workProjectFoldersOn(false, false, "work")).toBe(false);
  });

  it("greets by the part of the day, every hour landing in exactly one part", () => {
    const parts = Array.from({ length: 24 }, (_, hour) => workGreeting(hour));
    expect(parts[9]).toBe("morning");
    expect(parts[14]).toBe("afternoon");
    expect(parts[21]).toBe("evening");
    expect(parts[2]).toBe("evening");
    // Each part is one unbroken run of hours (treating the day as a circle).
    const changes = parts.filter((part, hour) => part !== parts[(hour + 23) % 24]).length;
    expect(changes).toBe(3);
  });

  it("picks a line from the hour's part of the day, and every line is reachable", () => {
    const seeds = [0, 0.2, 0.4, 0.6, 0.8, 0.99];
    for (const [hour, part] of [
      [9, "morning"],
      [14, "afternoon"],
      [21, "evening"],
    ] as const) {
      const lines = new Set(seeds.map((seed) => pickWorkGreeting(hour, seed).line));
      expect([...lines].every((line) => line.startsWith(`${part}.`))).toBe(true);
      expect(lines.size).toBeGreaterThan(1);
      expect(lines.has(`${part}.greet`)).toBe(true);
    }
    // Out-of-range seeds still land on a real line.
    expect(pickWorkGreeting(9, 1).line.startsWith("morning.")).toBe(true);
    expect(pickWorkGreeting(9, -1).line.startsWith("morning.")).toBe(true);
  });

  it("names the reader by first name on the greeting line, only when the name is known", () => {
    const greetSeed = [0, 0.2, 0.4, 0.6, 0.8].find(
      (seed) => pickWorkGreeting(9, seed).line === "morning.greet",
    )!;
    expect(pickWorkGreeting(9, greetSeed, "  Minh Nguyen ").name).toBe("Minh");
    expect(pickWorkGreeting(9, greetSeed).name).toBeNull();
    expect(pickWorkGreeting(9, greetSeed, null).name).toBeNull();
    expect(pickWorkGreeting(9, greetSeed, "   ").name).toBeNull();
    // The other lines never carry a name, so they read the same with or without one.
    for (const seed of [0, 0.2, 0.4, 0.6, 0.8]) {
      const pick = pickWorkGreeting(9, seed, "Minh");
      if (pick.line !== "morning.greet") expect(pick.name).toBeNull();
    }
  });

  it("gives the same greeting for the same opening, so it is stable while the home is open", () => {
    const opened = { hour: 16, seed: 0.37 };
    const first = pickWorkGreeting(opened.hour, opened.seed, "Minh");
    for (let render = 0; render < 5; render += 1) {
      expect(pickWorkGreeting(opened.hour, opened.seed, "Minh")).toEqual(first);
    }
  });

  it("keeps the home's greeting across remounts, and draws again for a new home or part of day", () => {
    const opened = workGreetingOpening(null, "draft-a", 9, 0.1);
    // The same home remounting later that morning keeps its seed, so the line holds.
    expect(workGreetingOpening(opened, "draft-a", 11, 0.9)).toBe(opened);
    // A new home draws its own line.
    expect(workGreetingOpening(opened, "draft-b", 9, 0.9)).toEqual({
      key: "draft-b",
      hour: 9,
      seed: 0.9,
    });
    // The same home met again in the evening greets for the evening.
    const evening = workGreetingOpening(opened, "draft-a", 19, 0.9);
    expect(pickWorkGreeting(evening.hour, evening.seed).line.startsWith("evening.")).toBe(true);
  });
});
