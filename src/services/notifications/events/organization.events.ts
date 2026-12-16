import { defineNotificationEvent, type NotificationEventDefinition } from "./define.js";

/**
 * Organisation membership events (M33 T33.4c).
 *
 * Every one of these is a change to what somebody may do, which is why the
 * breakdown makes them an acceptance criterion rather than a nicety: access
 * granted or taken away silently is access nobody can audit, and the person it
 * happened to is the one best placed to notice it was wrong.
 *
 * Four go to the USER whose access changed and one to the ADMIN who invited —
 * deliberately not the ops inbox, because the person waiting on an acceptance is
 * the one who sent it, not whoever reads alerts.
 */
export const organizationEvents: NotificationEventDefinition[] = [
  defineNotificationEvent({
    key: "organization.invitation_sent",
    label: "Organization invitation sent",
    description: "Invites somebody to join an organization, carrying the acceptance link.",
    audience: { user: true },
    group: "essential_delivery",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["organizationName", "acceptUrl", "expiresAt"],
    defaults: {
      subject: "You have been invited to join {{organizationName}}",
      body:
        "<p>You have been invited to join <strong>{{organizationName}}</strong> on {{siteName}}.</p>" +
        '<p><a href="{{acceptUrl}}">Accept the invitation</a></p>' +
        "<p>The invitation can be used once, and expires on {{expiresAt}}.</p>",
    },
  }),
  defineNotificationEvent({
    key: "organization.invitation_accepted",
    label: "Organization invitation accepted",
    description: "Tells the person who sent an invitation that it was accepted.",
    audience: { user: true },
    group: "organization_membership",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["organizationName", "email"],
    defaults: {
      subject: "{{email}} joined {{organizationName}}",
      body: "<p><strong>{{email}}</strong> accepted your invitation to {{organizationName}}.</p>",
    },
  }),
  defineNotificationEvent({
    key: "organization.role_changed",
    label: "Organization role changed",
    description: "Notifies a member that their role inside an organization changed.",
    audience: { user: true },
    group: "organization_membership",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["organizationName", "roleName"],
    defaults: {
      subject: "Your role at {{organizationName}} has changed",
      body: "<p>Your role at <strong>{{organizationName}}</strong> is now {{roleName}}.</p>",
    },
  }),
  defineNotificationEvent({
    key: "organization.membership_suspended",
    label: "Organization membership suspended",
    description: "Notifies a member that their access to an organization was suspended.",
    audience: { user: true },
    group: "organization_membership",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["organizationName"],
    defaults: {
      subject: "Your access to {{organizationName}} has been suspended",
      body:
        "<p>Your access to <strong>{{organizationName}}</strong> has been suspended.</p>" +
        "<p>Contact that organization's administrator if you believe this is a mistake.</p>",
    },
  }),
  defineNotificationEvent({
    key: "organization.membership_removed",
    label: "Organization membership removed",
    description: "Notifies a person that they were removed from an organization.",
    audience: { user: true },
    group: "organization_membership",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["organizationName"],
    defaults: {
      subject: "You have been removed from {{organizationName}}",
      body: "<p>You are no longer a member of <strong>{{organizationName}}</strong>.</p>",
    },
  }),
];
