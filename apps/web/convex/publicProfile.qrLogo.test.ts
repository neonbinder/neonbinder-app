/**
 * NEO-810 — `upsertPublicProfile` and the QR logo: the client drops an
 * `undefined` arg, so "remove the QR logo" arrives as "" and clears the field.
 */
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

const ME = { subject: "qrlogo_user_aaaa" };

describe("upsertPublicProfile — qrLogoUrl", () => {
  test("an empty string clears a stored QR logo, and the other fields are untouched", async () => {
    const t = convexTest(schema, modules);
    const me = t.withIdentity(ME);
    await me.mutation(api.publicProfile.upsertPublicProfile, {
      username: "qr-seller",
      tagline: "Vintage",
      qrLogoUrl: "https://blob.test/qr.png",
    });
    expect((await me.query(api.publicProfile.getMyPublicProfile, {}))?.qrLogoUrl).toBe(
      "https://blob.test/qr.png",
    );
    await me.mutation(api.publicProfile.upsertPublicProfile, {
      username: "qr-seller",
      tagline: "Vintage",
      qrLogoUrl: "",
    });
    const after = await me.query(api.publicProfile.getMyPublicProfile, {});
    expect(after?.qrLogoUrl).toBeUndefined();
    expect(after?.tagline).toBe("Vintage");
  });

  test("an empty string on a first save stores no QR logo", async () => {
    const t = convexTest(schema, modules);
    const me = t.withIdentity(ME);
    await me.mutation(api.publicProfile.upsertPublicProfile, { username: "qr-seller", qrLogoUrl: "" });
    const rows = await t.run((ctx) => ctx.db.query("publicProfiles").collect());
    expect(rows).toHaveLength(1);
    expect("qrLogoUrl" in rows[0]).toBe(false);
  });

  test("a url is stored, and an omitted arg leaves the stored logo as is", async () => {
    const t = convexTest(schema, modules);
    const me = t.withIdentity(ME);
    await me.mutation(api.publicProfile.upsertPublicProfile, {
      username: "qr-seller",
      qrLogoUrl: "https://blob.test/qr.png",
    });
    await me.mutation(api.publicProfile.upsertPublicProfile, { username: "qr-seller" });
    expect((await me.query(api.publicProfile.getMyPublicProfile, {}))?.qrLogoUrl).toBe(
      "https://blob.test/qr.png",
    );
  });
});
