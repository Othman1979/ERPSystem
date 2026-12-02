# ADR-049: Platform approval for self-signups

## Context

Self-service registration currently activates a tenant's trial immediately. Operators need a switch to review new companies before they can use tenant APIs, without changing registration behavior for deployments that do not opt in.

## Decision

When `SIGNUP_APPROVAL=true`, shared and isolated self-signups create a `PENDING_APPROVAL` tenant without a trial end date or subscription. Tenant APIs return HTTP 403 for all methods until a platform administrator approves or rejects the signup. Authentication routes needed to display the waiting screen remain available.

Platform administrators approve pending tenants into `TRIAL`, creating the configured trial subscription, or reject them into `CANCELLED`. Generic status changes and subscription creation cannot move a pending tenant. The web app shows a localized waiting page and exposes pending approvals in the platform console. The setting defaults to `false`.

## Consequences

Deployments can enable manual review without changing existing tenants or default signup behavior. Pending accounts retain their user, company, membership, and provisioning data but cannot use the ERP until approved. Windows LAN deployments keep approval disabled unless the operator deliberately enables it.
