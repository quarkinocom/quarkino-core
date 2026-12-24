import {
  definePrincipalType,
  type StreamPrincipal,
} from "../../../modules/kernel/public/realtime.js";
import { visitorStillStands } from "./visitor-identity.service.js";

/**
 * A widget's visitor, as the realtime layer knows it (#183 D2, D-011 §5.1,
 * K3): the helpdesk's principal type, contributed through
 * `realtimePrincipals`.
 *
 * The layer knows a principal by its type and its id, and asks this type, never
 * a table, whether it still stands: {@link visitorStillStands} admits only a
 * visitor that exists and is not revoked, of a widget that is switched on and
 * not revoked, in an organisation that is active. It is asked when a ticket is
 * spent and at every recheck of an open connection, so a revoked visitor loses
 * its connection within one recheck.
 *
 * A ticket for a visitor is minted by the widget's own route (D3) with
 * `issuePrincipalTicket(visitorPrincipal(visitor.id), topics, { origin })`,
 * after the route has resolved the visitor from its token
 * (`resolveVisitor`): the principal's id is the visitor's, and never anything
 * a request named. Which topics it may then read is each kind's audience to
 * decide (D3, D7): a principal passes no `owner` or `capability` audience.
 *
 * The type is `helpdesk.visitor`: the kernel keys a principal type
 * `<unit>.<subject>` for the unit that mints its tickets.
 */
export const VISITOR_PRINCIPAL_TYPE = "helpdesk.visitor";

/** Three connections a visitor (two tabs and a reconnect), as livechat-product §10 says. */
const VISITOR_CONNECTIONS = 3;

export const helpdeskVisitorPrincipal = definePrincipalType({
  type: VISITOR_PRINCIPAL_TYPE,
  description:
    "A visitor of an organisation's chat widget: a browser holding the visitor token the widget minted it, which is not a user of the instance.",
  stillStands: visitorStillStands,
  maxConnections: VISITOR_CONNECTIONS,
});

/** The principal a visitor connects as. */
export function visitorPrincipal(visitorId: string): StreamPrincipal {
  return { type: VISITOR_PRINCIPAL_TYPE, id: visitorId };
}
