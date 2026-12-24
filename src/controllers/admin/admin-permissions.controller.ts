import { isPersonOf } from "../../services/user/person-reach.js";
import type { FastifyReply, FastifyRequest } from "fastify";
import { prisma } from "../../database/prisma.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import { resolveMessage } from "../../i18n/message-catalog.js";
import { buildPermissionCatalog } from "../../services/authz/catalog.js";
import { listGrantableCapabilities } from "../../services/authz/role-admin.service.js";
import { explainPermission, SUBJECT_NOT_FOUND } from "../../services/authz/denial-explainer.js";
import { holdsHere } from "../../services/organization/organization-access.js";
import { adminAccess } from "../../services/authz/admin-access.js";
import { resolveAdminActors, unknownActor } from "../../services/actor/actor.js";
import { ForbiddenError, NotFoundError } from "../../utils/app-error.js";

/**
 * `GET /admin/permissions` — the matrix the panel renders (M33 T33.2d).
 *
 * The catalog is built per request, so a content type created a moment ago is
 * in it. Labels resolve through the message catalog, which already falls back
 * to the `en` baseline and then to the key itself — so a missing translation
 * degrades to English, never to a blank cell and never to a 500.
 *
 * A content type's label is its own `name`, because that is the word the
 * operator chose; only the STRUCTURAL labels (groups, actions, built-in
 * resources) come from the catalog.
 */
export async function getPermissionCatalog(request: FastifyRequest, reply: FastifyReply) {
  const locale = await resolveRequestLocale(request);
  const [entries, contentTypes] = await Promise.all([
    buildPermissionCatalog(),
    prisma.contentType.findMany({ select: { key: true, name: true } }),
  ]);
  const typeNames = new Map(contentTypes.map((t) => [`content.${t.key}`, t.name]));

  const label = (key: string, fallback: string) => resolveMessage(key, locale, { fallback });

  const byGroup = new Map<string, { key: string; label: string; resources: unknown[] }>();
  for (const entry of entries) {
    let group = byGroup.get(entry.groupKey);
    if (!group) {
      group = {
        key: entry.groupKey,
        label: label(`authz.group.${entry.groupKey}`, entry.groupKey),
        resources: [],
      };
      byGroup.set(entry.groupKey, group);
    }
    group.resources.push({
      key: entry.resourceKey,
      label:
        typeNames.get(entry.resourceKey) ??
        label(`authz.resource.${entry.resourceKey}`, entry.resourceKey),
      developerOnly: entry.developerOnly,
      actions: entry.actions.map((action) => ({
        key: action,
        label: label(`authz.action.${action}`, action),
        permission: `${entry.resourceKey}.${action}`,
      })),
    });
  }

  return reply.code(200).send({ groups: [...byGroup.values()] });
}

/**
 * `GET /admin/permissions/explain` — "why was I denied?" (#151, M34).
 *
 * A 403 is deliberately mute, so the operator holding the support ticket has to
 * reassemble the answer from a role's grants, an alias table, a membership and
 * the acting organisation. This answers it directly, and answers it BOTH ways:
 * a `granted` verdict is what makes the endpoint a QA tool rather than only a
 * support tool — "the panel says she can, prove it" is the same question.
 *
 * ## Two gates, not one
 *
 * The route requires `roles.view`, because seeing how grants resolve is part of
 * administering them. Asking about SOMEBODY ELSE additionally requires
 * `users.view`: without it the endpoint would let anyone who may look at roles
 * probe another account's standing, and "is this id an active administrator"
 * is exactly the fact `users.view` exists to gate. Asking about yourself needs
 * neither — a person's own access is not a disclosure to them.
 */
export async function explainPermissionDenial(request: FastifyRequest, reply: FastifyReply) {
  const admin = request.adminUser;
  if (!admin) throw new ForbiddenError({ messageKey: "auth.you_do_not_have_permission_to" });

  const query = request.query as { permission: string; userId?: string; organization?: string };
  const subjectId = query.userId ?? admin.id;
  if (subjectId !== admin.id && !holdsHere(admin, "users.view")) {
    throw new ForbiddenError({ messageKey: "auth.you_do_not_have_permission_to" });
  }

  // Which organisations this caller may ask ABOUT (#1116): any, acting at the
  // root or holding the grant `@all_orgs`; otherwise the one they act in, which
  // is also what an omitted `organization` means for them — not the instance.
  const anywhere =
    admin.organization.isRoot || adminAccess(admin, "roles.view").orgScope === "all_orgs";
  // Somebody of their own organisation, or the answer for nobody (#222).
  if (
    !anywhere &&
    subjectId !== admin.id &&
    !(await isPersonOf(subjectId, admin.organization.id))
  ) {
    throw new NotFoundError({ messageKey: "user.not_found" });
  }
  const explanation = await explainPermission(
    subjectId,
    query.permission,
    anywhere ? query.organization : (query.organization ?? admin.organization.key),
    anywhere ? {} : { confinedTo: admin.organization.key },
  );
  if (explanation === SUBJECT_NOT_FOUND) {
    throw new NotFoundError({ messageKey: "user.not_found" });
  }

  const [locale, actors] = await Promise.all([
    resolveRequestLocale(request),
    resolveAdminActors([subjectId]),
  ]);

  return reply.code(200).send({
    subject: actors.get(subjectId) ?? unknownActor(subjectId),
    ...explanation,
    reasonLabel: resolveMessage(`authz.denial.${explanation.reason}`, locale, {
      fallback: explanation.reason,
    }),
  });
}

/**
 * `GET /admin/roles/capabilities` — the role editor's catalogue (M72 T72.5):
 * what a role may be granted on this instance, read from its composition.
 */
export async function getGrantableCapabilities(request: FastifyRequest, reply: FastifyReply) {
  const locale = await resolveRequestLocale(request);
  return reply.code(200).send(listGrantableCapabilities(locale));
}
