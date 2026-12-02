// Authenticated app API (session cookie from anviinnovate.com sign-in).
import { handle, router } from "../lib/http.mjs";
import { requireUser } from "../lib/auth.mjs";
import { coreRoutes } from "./core-routes.mjs";
import { watchRoutes } from "./watch-routes.mjs";
import { pvRoutes } from "./pv-routes.mjs";
import { approvalRoutes } from "./approvals.mjs";
import { billingRoutes } from "./billing-routes.mjs";

const routes = router([...coreRoutes, ...watchRoutes, ...pvRoutes, ...approvalRoutes, ...billingRoutes]);

export const handler = handle(async (event) => {
  if (event.requestContext?.http?.method === "OPTIONS") return routes(event);
  const user = await requireUser(event);
  return routes(event, { user });
});
