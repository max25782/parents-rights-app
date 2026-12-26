import { adminHeaders } from "./supabase-admin.service";

describe("adminHeaders", () => {
  it("новый секретный ключ идёт только в apikey", () => {
    expect(adminHeaders("sb_secret_abc")).toEqual({ apikey: "sb_secret_abc" });
  });
  it("старый service_role (JWT) идёт и в Authorization", () => {
    expect(adminHeaders("eyJhbGciOi.x.y")).toEqual({ apikey: "eyJhbGciOi.x.y", authorization: "Bearer eyJhbGciOi.x.y" });
  });
});
