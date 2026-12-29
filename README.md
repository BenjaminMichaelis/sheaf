# sheaf
Leader-first relational capture for churches: capture the people you meet, keep 'my people' in your phone, and follow up with AI drafts you send yourself. AI for Church Hackathon 2026.

## Development

Prerequisites: .NET SDK (see `global.json`), Docker, and the [Aspire CLI](https://aspire.dev) 17+ (the AppHost build uses the CLI bundle; it falls back to `dnx` when `aspire` is not on `PATH`).

```pwsh
aspire run          # API, SQL Server, migrations and the React frontend; API at http://localhost:5285
```

The React + Vite PWA lives in `Sheaf.Web` (requires Node and pnpm; Aspire runs `pnpm install` and `pnpm dev`, proxying `/api` to the backend).

Backend-only build/test: `dotnet build Sheaf.Backend.slnf`, then `dotnet test --project <test csproj>`.

For separate worktree SQL storage, use a unique, stable container suffix:

```pwsh
aspire start --non-interactive --isolated --apphost Sheaf.AppHost\Sheaf.AppHost.csproj -- --Sheaf:ContainerSuffix=local-dev --DisableDbGate=true
```

Reuse the suffix to retain the database; a new suffix creates fresh storage.
`--isolated` alone does not isolate named SQL volumes. DBGate is disabled to avoid
its shared container name; backend port `5285` must still be free.

### Regenerating API types

From the repository root, using the SDK and pnpm versions pinned in the repository:

```pwsh
Set-Location Sheaf.Web
pnpm install --frozen-lockfile
pnpm run gen:api
```

Commit the generated `Sheaf\openapi\v1.json` and `Sheaf.Web\src\api\schema.d.ts`
after API contract changes; do not edit them by hand. No running app or database
is needed. CI checks that both artifacts are current.

### Authentication and tenancy

Identity cookies authenticate accounts; a church is selected automatically at sign-in
only when the account has exactly one membership. Authentication alone does not grant
access to a church.

Authenticated accounts can select a member church with `POST /api/auth/church/{churchId}`.
The target membership is rechecked before a new Identity cookie is issued; inaccessible
and nonexistent churches both return 403. A switch is refused with 409 while tenanted
entities are tracked by the request context.

The Identity cookie represents one active church and is shared by all browser tabs.
Unsafe requests under `/api/church` must include `X-Sheaf-Church` with the church ID
currently shown by the client, in `D` Guid format. Missing, malformed, or mismatched
values return 409 ProblemDetails; safe methods do not require the header. After a
successful switch, clients should update their shared cookie state and reload stale tabs.
The web app does this when the *account* changes (sign-in, email verification, password reset,
sign-out): tabs showing a different account drop what they cached and look up who is signed in
before showing more.

A request may also name the account its tab shows in `X-Sheaf-Account` (the `userId` from
`/api/auth/user`). If the cookie signs in a different account, an endpoint that needs sign-in
returns 409 ProblemDetails (`account-header-conflict`) without running. The web app sends it on
those requests, reads included and sign-out excepted, because another tab can change the account
at any moment. It is optional and, like the church header, a consistency check rather than authorization.

The church check rejects stale-tab writes whose cookie and displayed church disagree; it does not
cancel requests already in flight or serialize concurrent cookie updates. This consistency
header is not CSRF protection; the request-origin gate described below provides that protection.

### Accounts and email verification

An account can't sign in until its email is verified. `POST /api/auth/register` takes a
name, email and password, emails a six-digit code, and returns 202 without signing in.
It answers the same way when the address already has an account, and never changes an
existing account: a verified owner gets a "you already have an account" email, and an
unverified one gets a code. `POST /api/auth/confirm-email` takes the code and a password,
verifies the email, **sets that password**, and signs in. The
code proves the caller owns the address, so someone who registered another person's
address first is locked out once the owner confirms. A correct password on an unverified
account makes login return 403 with type `tag:sheaf,2026:problems/email-not-confirmed`
and email a new code; a wrong one returns the usual 401.

`resend-confirmation` and `forgot-password` always return 202. `resend-confirmation` sends
at most one email per address per minute; `forgot-password`'s limit is described below.
`forgot-password` emails a link to the web app's
`/reset-password` page with the account id and a token in the fragment.
`reset-password` takes those and the new password, sets it, verifies the email, lifts any
lockout, signs in, and signs out other sessions at their next cookie check (within five
minutes). A signed-in account changes its sign-in email with `POST /api/auth/email`
(current password; a code goes to the new address, or a notice if another account uses
it) and `POST /api/auth/email/confirm`; the old address is told about the change. The
sign-in email is separate from `Person.Email`, which staff and leaders can edit.
`PUT /api/auth/profile` changes the account's first and last name. Account and invitation
addresses must be bare (`ada@example.org`, not `Ada <ada@example.org>`), so the
display-name, comment and route forms of one address can't become separate accounts.
Provider aliases (`ada+1@example.org`, Gmail's dots) still can, and each such account has
its own email limits; the per-IP rate limit is what bounds those. Accounts made in those forms
before they were refused share a one-minute wait between emails of a kind per mailbox, separate
from the bare address's own, so they can't hold up its owner. For reset links, only unverified
ones share it, and each account keeps its own doubling wait, so a stranger's accounts can't hold
up one the mailbox's owner has verified.

Verification and email-change codes exist only once emailed (`EmailCodeTokenProvider`,
stored in `AspNetUserTokens`). Each works once, expires after 10 minutes, is discarded
after 5 wrong guesses, and becomes invalid if the account's email or security stamp
changes. Each guess is recorded before it is compared, so parallel guesses can't exceed the
limit, and after 20 wrong codes in a row the account gets and accepts no anonymous codes
for a day. Anonymous requests (register, resend) send at most 10 codes per account and
purpose per day. Signing in with the correct password can send codes up to 20 a day in
all and isn't stopped by the 20-wrong-codes cool-off, so using up the anonymous allowance
can't stop the owner from verifying, and knowing the password still doesn't give unlimited
guesses. Starting an email change issues a code whether or not the new address is taken,
so the caller's own code state doesn't reveal which addresses have accounts. Wrong codes
don't count toward sign-in lockout, so guessing can't lock someone out. Stored codes are
protected with Data Protection, so reading the database isn't enough to test guesses
offline. Emails are unique (`EmailIndex` is a unique index).

Reset links (`PasswordResetTokenProvider`, Identity's Data Protection token) expire after
an hour and stop working once the password, email or security stamp changes. They can't be guessed, so reset has
no daily cap or wrong-guess limit for a stranger to use up: since a reset also lifts a
lockout, someone who knows an address can't keep its owner both locked out and unable to
reset. Instead, the wait between links to one account doubles with each link, from a
minute up to half an hour, which is less than a link's lifetime, so the owner can always
get a working link (older unverified accounts sharing a mailbox may also wait for each
other, as above). A reset, or a day with no link sent, starts the wait at a minute again.
The wait is kept in memory, like the other email cooldowns: the API runs as one replica,
and a restart starts every wait at a minute again.
Login answers an unknown address and a locked-out account after the same password
hashing as a wrong password, so the work that dominates response time doesn't show which
addresses have accounts. (A wrong password on a real account also saves its failed-attempt
count, a far smaller cost.)

Email is queued and sent after the response. Locally the AppHost runs Mailpit; open its
web UI from the dashboard to read codes and links. Without the AppHost, Development logs each
message instead. Outside Development and Testing, startup requires:

| Configuration key | Notes |
| --- | --- |
| `Email:Smtp:Host` | Required |
| `Email:From` | Required, e.g. `Sheaf <no-reply@example.org>` |
| `Email:Smtp:Port` | Default 587 |
| `Email:Smtp:EnableSsl` | Default true, and must stay true. Port 465 uses TLS from the start; other ports require STARTTLS |
| `Email:Smtp:UserName`, `Email:Smtp:Password` | Optional |
| `Email:WebAppUrl` | Required: the web app's https address, e.g. `https://app.example.org`, which links in emails open. The AppHost sets it locally |

The `AccountEmailVerification` migration marks every existing account unverified and
ends existing sessions, since registration used to confirm emails without sending anything.

### Invitations

An Admin invites the person behind a Person record with
`POST /api/church/people/{personId}/invitations`, giving an email and a role up to their own.
The web app fills in `Person.Email`, and the Admin can change it. The email links to
`/invitations/accept?church={churchId}#token={token}` in the web app. The token is 32 random
bytes, and only its SHA-256 hash is stored. It sits in the URL fragment, so browsers never
send it to a server or in a Referer header. The email names the church, the role and the
inviter, and nothing from the Person record. An invitation works once and expires after 7
days. A new one for the same Person revokes the open one, and a unique index keeps each Person
to one open invitation even when two Admins invite at once. Merged and inactive people can't
be invited, and merging revokes the duplicate's open invitation.

`POST /api/invitations/preview` shows a link's church, role, address and status without
signing in. `POST /api/invitations/accept` needs a signed-in, verified account whose email is
the invited address. In one save it creates the account's membership (or raises its role,
never lowering it), sets `Person.UserId`, and records the acceptance. The session then
switches to that church, as a church switch does. Accepting fails, and changes nothing, when
the Person is already linked to another account or the account is linked to another Person in
that church, so an Admin can decide what's right. It also fails when the Person was made
inactive or the Admin who sent the invitation is no longer an Admin, so a pending invitation
can't hand out access its sender has lost. Accepting again with the same account only
selects the church.

Admins list invitations with `GET /api/church/invitations` (optionally `?personId=`) and
revoke pending ones with `POST /api/church/invitations/{id}/revoke`. The invitation row is the
audit record: who invited and when, who revoked it and when, and when it was accepted. Only
the invited address can accept, so that address is who accepted. Problem types are listed in
`InvitationProblems`.

Accepting selects the invitation's church for the request before the account is a member, so
`InvitationAcceptance` is a second audited caller of the tenant initializer, next to
`ChurchAccessService`.

### Authentication request security

Every POST, PUT, PATCH, and DELETE, including anonymous login and registration, must
provide a verifiable browser origin. An explicit `Origin` must match `AllowedOrigins`
or the API's effective scheme/host/port. Without `Origin`, `Sec-Fetch-Site: same-origin`
is accepted; if fetch metadata is also absent, the `Referer` origin is checked. An
explicit invalid/disallowed Origin or non-same-origin fetch metadata cannot be bypassed
with lower-priority headers. Unverifiable writes return 403 ProblemDetails. Safe methods
are unaffected. Manual/native clients must send an allowed `Origin`, not merely the
church-consistency header. Development permits HTTP(S) localhost origins at any port.

Outside Development, startup requires a nonempty `AllowedOrigins` array of explicit
HTTP(S) origins (no credentials, paths, queries, or fragments); there is no placeholder
fallback. Configure the actual browser frontend origins, including non-default ports.
The offline OpenAPI generator is exempt from the missing-origin startup check.

Identity uses the secure, HttpOnly `__Host-sheaf` cookie, with path `/`, no Domain,
and a 14-day sliding authentication lifetime. Remember-me cookies persist until their
expiry; non-remembered cookies remain session cookies. SameSite is None in Development
and Lax elsewhere. Existing cookies under the old name require a fresh login.

Incorrect passwords count toward account lockout; all failed logins return the same
401 response, including unknown and locked accounts. Login, registration, the account
email endpoints, and church switching share an IP-based, queue-free fixed-window limiter returning 429. Its counters
are in-memory and **per application instance**, not distributed across replicas.
These positive settings are tunable (defaults shown):

| Configuration key | Default |
| --- | --- |
| `Authentication:Lockout:MaxFailedAccessAttempts` | 5 |
| `Authentication:Lockout:Minutes` | 5 |
| `Authentication:RateLimit:PermitLimit` | 10 |
| `Authentication:RateLimit:WindowSeconds` | 60 |

Forwarded headers run first. The API accepts `X-Forwarded-For` and
`X-Forwarded-Proto` only from explicitly configured `ForwardedHeaders:KnownProxies`
(IP address array) or `ForwardedHeaders:KnownNetworks` (CIDR array). Both default to
empty, disabling forwarding rather than trusting arbitrary peers. Configure only your
deployment's actual trusted proxy addresses/ranges; no deployment trust range is guessed.
`ForwardedHeaders:ForwardLimit` defaults to 1 and must be positive. There is no reliance
on `ASPNETCORE_FORWARDEDHEADERS_ENABLED`, and forwarded Host is not enabled. Forwarded
client IPs determine rate-limit partitions; the effective scheme determines the API
origin check. Configure `AllowedHosts` appropriately for your public API hosts.

### Production deployment requirements

Configure `AllowedOrigins` with the deployed browser origins and
`ForwardedHeaders:KnownProxies` and/or `ForwardedHeaders:KnownNetworks` with only the
deployment's trusted proxy addresses or ranges. Configure
`DataProtection:KeyVaultKeyIdentifier` with an HTTPS Azure Key Vault key identifier.
Outside Development and Testing, runtime startup requires this setting; offline OpenAPI
generation is exempt. The API persists its shared Data Protection key ring in the
`DataProtectionKeys` table, scoped to the application name `Sheaf`, and protects those
keys with Azure Key Vault through `ManagedIdentityCredential` (system-assigned managed identity only).
Grant that identity permission to get, wrap, and unwrap the configured key. Use a
versionless key identifier when enabling Key Vault key rotation.

First-administrator seeding is not yet defined; production provisioning must account
for creating the initial administrator.

Church-owned entities implement `Sheaf.Data.Tenancy.ITenanted`. EF query filters and
write guards enforce church ownership; queries require a selected church. These are
application-level protections, not database row-level security.

`BannedSymbols.txt` restricts filter bypass and tenant-context initialization (RS0030).
New exemptions require security review.

SQL-backed tests require a Docker-compatible container runtime and an amd64-capable
host for SQL Server. They use isolated, migrated catalogs.

### People and groups foundation

The backend tracker endpoints under `/api/church` persist church-owned People,
optional households, group types, groups, and dated group assignments: one interval in
which a Person held one role (`Member` or `Leader`) in a group. See `Sheaf/Tracker.http`
for requests.
Person `FirstName` and group names/starting instants are required; `LastName`,
contacts, households, and group types are optional. Display `Name` is the supplied
first name followed by the optional surname; names are never guessed or split.
`IsActive` is explicit lookup eligibility, not automatic inactivity or erasure. An
update that omits `IsActive` keeps the current value, and only `PeopleManage` holders
(Staff and Admin) may change it. Each Person records `CreatedAt` (defaulted by the
database for imports) and, when created through the API, `CreatedByUserId`. Neither is a
foreign key, so the audit survives account deletion and later duplicate review can tell
an original from a copy.

Staff and Admin create People, manage group types, create/update/end groups, and add,
end, or change the role of leaders.
What a group role allows within its group is mapped in `GroupRolePermissions`: a
current Leader may see the group, manage its Members, and record its meetings; a Member
role grants nothing, so being on a roster never gives an account access.
Leaders edit names and contacts only for people currently on their groups' rosters.
A Leader can add only people they can already see; adding a person to a group would
otherwise unlock that person's profile, so bringing someone new into a group is a Staff
action.
A person has at most one assignment in a group at any instant. Adding someone already in
the group returns 409; to promote or step down, `POST .../assignments/{id}/role` ends the
current assignment and starts one in the new role, so the history keeps both intervals.
Every role counts toward the roster used for absences. Leave/rejoin history is
supported. Ending a group retains it and all assignment intervals; group end bounds
their effective activity without rewriting history. There are no tracker delete or
automatic-merge endpoints.

Every guest becomes a Person, so duplicates are expected. Staff and Admin
(`PeopleManage`) review them: `GET /people/duplicates` lists pairs of active people
with the same full name, email or phone (phones compare digits only), earlier record
first, and `POST /people/duplicates/dismissals` marks a pair as different people so it
stops appearing. `POST /people/{survivorId}/merge` takes the survivor's version in
If-Match and the duplicate's id and version in the body. For last name, email, phone and
household, each field can be `Merge` (the default: the survivor's value, or the
duplicate's when the survivor's is blank), `Survivor` or `Duplicate`. First name keeps
the survivor's unless `Duplicate` is chosen. In one transaction, the merge:

- moves attendance to the survivor. Where both were at the same meeting, the earlier
  record stays and the other is taken off the list as history.
- moves group assignments. Overlapping intervals in the same group join into one, and
  separate ones stay separate. Across roles Leader wins, but never longer than the
  leadership itself: time counts as Leader only where a Leader interval covers it, and
  all other time stays Member. So leadership never starts earlier, lasts longer or fills
  a gap between leaderships, and a past or scheduled leadership never becomes current
  access.
- moves the account link if only the duplicate has one. If both have one, it returns
  409 with `reason: bothLinkedToAccounts`.
- makes the survivor active if either person was.
- moves "not a duplicate" decisions to the survivor.
- deletes any household it leaves empty.

The duplicate is kept as read-only history: inactive, with no household or account, and
with `mergedIntoId`, the time and the merging account recorded. Only Staff and Admin can
read it, and lookup, assignment, households and further merges treat it as gone. A merge
cannot be undone.

People, households and groups carry a `version`, returned in the body and as a strong
`ETag`. Updating a person, household or group, and ending a group, require that version
in `If-Match`: a missing header returns 428 and a version that is no longer current
returns 412, so a client cannot overwrite an edit it never saw; reload and retry.
A person's version also changes when they move household, a household's when it gains
or loses a member, and a group's when assignments are added or ended. Assignment
writes need no `If-Match`, but because they bump the group's version, two writes that
race on the same group (including ending it) are serialized and the loser gets 409.
Other write races and constraint failures also return 409.

Every list (`group-types`, `groups`, members and leaders history) is paged
in a stable order: pass `limit` (1–200, default 50) and `offset`, and read the next page
from `nextOffset`, which is null on the last page.

Leadership belongs to a Person, not a separate account access assignment. The optional
`Person.UserId` links a Person to an account. Non-null links are unique per
`(ChurchId, UserId)`. Only accepting an Admin's invitation creates a link (see
Invitations); nothing links people by matching emails or names. Unlinked leaders fail
closed for scoped resources. Access additionally
requires the account's persisted membership in that same church; a link alone or a
link in another church never grants access. Existing account/church role lifecycle
and cookie switching remain unchanged.

Roles form a ladder. An account holds one role per church, so each role includes
everything the role below it can do:

| Permission | Leader | Coordinator | Staff | Admin |
|---|---|---|---|---|
| `TrackerAccess`: use the tracker within the caller's own groups | ✓ | ✓ | ✓ | ✓ |
| `TrackerManage`: every group, group types, leadership | | | ✓ | ✓ |
| `PeopleManage`: every person, active state, resolving duplicates | | | ✓ | ✓ |
| `ManageMemberships`: which accounts use the church, with which role | | | | ✓ |

Coordinator behaves like a Leader until coordinator-specific scope is defined.

Authorization is split the way ASP.NET Core recommends. Which operations a role may
call is declared on the endpoints: every tracker route requires `TrackerAccess`,
creating a Person requires `PeopleManage`, and creating group types and groups,
updating or ending groups, and adding or ending leadership require `TrackerManage`.
Every permission check reads the selected membership's persisted role, not the role
claim, so a demotion or revocation applies on the next request rather than after the
cookie's five-minute revalidation. That read is shared with the tracker's current
actor, so each request reads the membership once. Which rows a caller reaches depends on loaded data, so it stays
in `TrackerScope`: SQL-translatable group/person scopes, household rules, and the
Staff-only `IsActive` change on a Person. History/concurrency protections remain in
application operations; HTTP problem responses are translated at the endpoint boundary.

Staff and leaders may manage whole households associated with accessible people,
including members outside their groups. A Leader may keep or remove a household's
existing members, but may add only people they can already see; a new household must
include at least one such person. Household responses expose identifiers and
first names, not full profiles or contacts; household authority does not grant
outside-group profile rights. An omitted/blank household label preserves the existing
label, or defaults to `The {LastName} Family` using the first submitted `MemberIds`
entry. If that person has no surname (or the list is empty), the label stays unset;
other members' surnames are not substituted. Explicit labels are editable and take
precedence.

Name lookup lets any tracker user find any active person in the church, so a Leader
can record who attended. It returns only the identifier, display name and optional
household label, never groups, contacts or household members. A search needs at least
two characters: two-character terms match the start of a first or last name (`Bo`
finds Bo, Bob and Bolton), and longer terms match anywhere in the full name. At most 20
results come back, with no paging, and each account may search 60 times a minute
(`Tracker:LookupRateLimit`) before receiving 429.
Unsafe tracker requests retain the `X-Sheaf-Church` stale-tab check.

Attendance and discipleship are deferred. Future attendance infers absence when a
rostered person does not attend; no separate absence workflow or visitor category
is introduced. Existing consent/trust requirements and Person erasure/anonymization
policy remain applicable; inactivity does not trigger erasure.

### Planning Center connection

A church Admin (`ManageIntegrations`) connects the church to one Planning Center
organization with OpenID Connect (authorization code + PKCE), run by ASP.NET Core's
OpenID Connect handler (scheme `PlanningCenter`). The handler validates state,
correlation, the code exchange, and the id token (signature, issuer, audience, nonce)
against Planning Center's discovery document; the organization comes from the id
token. Its events save the connection and redirect, so it never signs anyone in. Sheaf
revokes tokens itself, since the handler has no revoke. Refreshing tokens comes with the
first feature that calls Planning Center's API. Sheaf uses one Planning Center
OAuth application for all churches; it is configured in the `PlanningCenter` section.
Locally, set the AppHost's optional parameters, which it passes to the API (unset ones
are skipped, and the integration stays unconfigured):

```pwsh
dotnet user-secrets set Parameters:planning-center-client-id "<client id>" --project Sheaf.AppHost
dotnet user-secrets set Parameters:planning-center-client-secret "<secret>" --project Sheaf.AppHost
dotnet user-secrets set Parameters:planning-center-redirect-uri "http://localhost:5285/api/integrations/planning-center/callback" --project Sheaf.AppHost
dotnet user-secrets set Parameters:planning-center-return-url "<frontend origin>/settings/integrations" --project Sheaf.AppHost
dotnet user-secrets set Parameters:planning-center-user-agent "Sheaf (<contact URL or email>)" --project Sheaf.AppHost
```

The AppHost now keeps its secrets (including the SQL Server password Aspire generates) in
its user secrets. If an existing persistent `Sheaf-sql` container then fails with "Login
failed for user 'sa'", its data volume holds a password from before; give the checkout its
own container and volume instead of reusing it:

```pwsh
dotnet user-secrets set Sheaf:ContainerSuffix "<name>" --project Sheaf.AppHost
```

In production, set the Terraform variable `planning_center` in `Infra`. Store the client
secret in Azure Key Vault and pass its versionless secret ID as
`client_secret_key_vault_secret_id`; the container app reads it through a Key Vault
reference with the app's managed identity, which needs the Key Vault Secrets User role
on that secret. The secret value never goes into Terraform.

ClientId, ClientSecret, and RedirectUri must be set together or not at all; startup
fails otherwise. Planning Center requires a `User-Agent` naming the app and a way to
contact its operator, and may answer 403 to one that does not. The default,
`Sheaf/1.0`, has no contact, so outside Development and Testing startup fails unless
`UserAgent` includes an email or URL.

The redirect URI must be registered on the Planning Center OAuth application exactly.
Sheaf's sign-in cookie is host-only, so the callback must be served on the host that
set it: the API's host, or a frontend host that proxies `/api` to the API. `ReturnUrl`
(the frontend page to come back to) is required once the integration is configured.
Without these settings the status endpoint reports `configured: false` and connecting
returns 503.

- `GET /api/church/integrations/planning-center` returns the connection status.
- `GET /api/church/integrations/planning-center/connect?churchId=<selected church>` is
  a browser navigation, not a fetch: it redirects to Planning Center. It returns 400
  without `churchId`, 409 when `churchId` is not the selected church, 403 for a
  cross-site navigation (`Sec-Fetch-Site: cross-site`, following the Fetch Metadata
  resource isolation policy at https://web.dev/articles/fetch-metadata), and 503 when
  unconfigured.
- The callback redirects to `ReturnUrl` with `planningCenter=Connected`, `Denied`,
  `InvalidRequest`, `OrganizationInUse`, or `Failed`. Only the membership that started
  the connection can finish it, checked before the code is exchanged; a return without
  that Sheaf session is `InvalidRequest`.
- `DELETE /api/church/integrations/planning-center` revokes the token in Planning
  Center and forgets it, or returns 409 if another admin changed the connection
  meanwhile. Revoking does not remove Sheaf from the organization's
  authorized applications in Planning Center (planningcenter/developers#1419); a
  Planning Center admin removes it there if wanted.

Connections are stored as provider-neutral `ChurchIntegrations` rows (one per church
and provider), so another church management system can be added without a schema
change. Each provider's credentials are serialized into one value encrypted at rest
with Data Protection. The shared `IntegrationTenantLinks` table ensures an external
account, such as a Planning Center organization, is connected to only one church at a
time. Token requests are never retried, because an authorization code is single-use.

Planning Center behavior to honor when refresh arrives (Phase 2): access tokens last 2
hours and refresh tokens 90 days from the last refresh, so an idle connection needs a
background refresh; every refresh issues a new refresh token, and the old one is revoked
only once the new access token is used (planningcenter/developers#1310), and a repeat
authorization also gets a new pair (seen against the live service); a dead refresh
token is answered with `invalid_grant` (HTTP 401) or `invalid_request` with \"The refresh
token is no longer valid\" (#284, #1310, #1318), while other errors, such as a firewall's
403 page, must not be treated as a dead token (#1310).

### Mobile (Avalonia)

`Sheaf.Mobile*` holds the shared app plus Android, iOS, Browser and Desktop heads. Install workloads with `dotnet workload restore`. Android is built locally; iOS requires macOS (built in CI). Mobile apps run separately from Aspire; point them at the API (Android emulator: `http://10.0.2.2:5285`, iOS simulator: `http://localhost:5285`).

## License

AGPL-3.0. See `LICENSE`.
