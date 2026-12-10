/**
 * `<FAKE>/myslabs/api/v2/<MySlabs path>` (CONTRACT.md, "Fake MySlabs"). Never
 * forwarded anywhere: the token endpoint is sealed, everything else is
 * synthesised from the token's namespace. A request the fake has no model for
 * is a 501 `x-nb-fake: unrecorded` and a miss (method and template only).
 *
 * Mounted after the caller check, the load hold and the faults, so the body
 * parser runs first: `myslabsBodyParser`.
 */
import { createHash } from "node:crypto";
import express, { type Request, type RequestHandler, type Response, type Router } from "express";
import { normalisePath } from "../requestKey";
import type { MissOwner, StateStore } from "../state";
import { UNRECORDED_HEADER, bearerToken, headerScope } from "../routes/api";
import { LOST_CREATE_LOCAL, NOT_AUTHENTICATED_BODY } from "./errors";
import { tokenAnswer, userOfBasic, type MyslabsAnswer } from "./oauth";
import { matchMyslabsRoute, myslabsTemplatesFor } from "./paths";
import { accountOf } from "./state";
import { answerSlabs } from "./synth";
import type { MyslabsTokens, MyslabsUser } from "./tokens";

export const MYSLABS_TOKEN_BODY_LIMIT = 64 * 1024;
export const MYSLABS_JSON_BODY_LIMIT = 256 * 1024;

const TOKEN_PATH = "myslabs/api/v2/oauth2/token";

/** The fake's normalised path for a request under `/myslabs` (keeps the `myslabs/` prefix). */
export function myslabsPathOf(req: Request): string {
  return normalisePath(req.originalUrl.split("?")[0]);
}

/** One body parser per path class: the token form, or JSON. */
export function myslabsBodyParser(): RequestHandler {
  const form = express.urlencoded({ extended: false, limit: MYSLABS_TOKEN_BODY_LIMIT, parameterLimit: 20 });
  const json = express.json({ limit: MYSLABS_JSON_BODY_LIMIT });
  return (req, res, next) => (myslabsPathOf(req) === TOKEN_PATH ? form(req, res, next) : json(req, res, next));
}

/** The account a request's bearer token names, if it is a live fake MySlabs token. */
export function myslabsUserOf(req: Request, tokens: MyslabsTokens): MyslabsUser | null {
  return tokens.userForAccess(bearerToken(req));
}

/**
 * Fault and miss scope: the bearer token's namespace; on the token endpoint
 * the Basic client id's; else `x-nb-fake-ns`.
 */
export function myslabsScope(req: Request, tokens: MyslabsTokens): { ns: string } | { prefix: string } | null {
  const u = myslabsUserOf(req, tokens) ?? userOfBasic(req.get("authorization"));
  return u ? { ns: u.ns } : headerScope(req);
}

function send(res: Response, a: MyslabsAnswer): void {
  if (a.headers) res.set(a.headers);
  if (a.body === undefined) res.status(a.status).end();
  else res.status(a.status).json(a.body);
}

export interface MyslabsRouterDeps {
  state: StateStore;
  tokens: MyslabsTokens;
  now: () => number;
}

export function myslabsRouter(deps: MyslabsRouterDeps): Router {
  const { state, tokens, now } = deps;
  const router = express.Router();

  router.use((req: Request, res: Response) => {
    const method = req.method.toUpperCase();
    const path = myslabsPathOf(req);
    const user = myslabsUserOf(req, tokens);
    const owner: MissOwner = myslabsScope(req, tokens);
    const route = matchMyslabsRoute(method, path);
    if (!route) {
      // Only the method and template are kept: the path may hold an id, the body anything.
      const template = myslabsTemplatesFor(path)[0].slice(0, 200);
      const key = createHash("sha256").update(`${method}\n${template}`).digest("hex");
      state.recordMiss(owner, { key, kind: "needs-model", method, path: template });
      res.status(501).set(UNRECORDED_HEADER, "unrecorded").json({ error: "unrecorded", key });
      return;
    }

    if (route.op === "token") {
      send(res, tokenAnswer(tokens, req.get("authorization"), req.body));
      return;
    }

    if (!user) {
      res.status(401).json(NOT_AUTHENTICATED_BODY);
      return;
    }
    const seller = user.role === "seller";
    const account = seller ? accountOf(state.get(user.ns)) : null;
    const answer = answerSlabs(account, {
      op: route.op,
      params: route.params,
      query: new URLSearchParams(req.originalUrl.includes("?") ? req.originalUrl.slice(req.originalUrl.indexOf("?") + 1) : ""),
      body: req.body,
      now: now(),
      seller,
    });
    // `myslabsLostCreate`: the slab above was made; only its 201 is lost.
    if (res.locals[LOST_CREATE_LOCAL] === true && route.op === "createSlab" && answer.status === 201) {
      send(res, { status: 503, body: { message: "Service Unavailable" } });
      return;
    }
    send(res, answer);
  });

  return router;
}
