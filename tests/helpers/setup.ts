import { vi } from "vitest";

/*
 * Stand-ins for the Next.js request context: a cookie jar and request
 * headers that tests can control, and no-op cache revalidation.
 */

export const requestState = {
  cookies: new Map<string, string>(),
  headers: new Map<string, string>([
    ["host", "al-tomoh.test"],
    ["cf-connecting-ip", "203.0.113.7"],
    ["user-agent", "vitest"],
  ]),
};

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      requestState.cookies.has(name) ? { name, value: requestState.cookies.get(name)! } : undefined,
    set: (name: string, value: string) => void requestState.cookies.set(name, value),
    delete: (name: string) => void requestState.cookies.delete(name),
    getAll: () => [...requestState.cookies].map(([name, value]) => ({ name, value })),
  }),
  headers: async () => ({ get: (name: string) => requestState.headers.get(name.toLowerCase()) ?? null }),
}));

vi.mock("next/cache", () => ({
  unstable_cache: <T extends (...args: never[]) => unknown>(fn: T) => fn,
  revalidatePath: () => {},
  revalidateTag: () => {},
}));

vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>();
  return { ...actual, after: (fn: () => unknown) => void Promise.resolve().then(fn) };
});

vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw Object.assign(new Error(`NEXT_REDIRECT ${url}`), { digest: `NEXT_REDIRECT;${url}` });
  },
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: () => {
    throw new Error("tests must call __setEnvForTests()");
  },
}));
