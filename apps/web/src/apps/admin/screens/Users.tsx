import { zodResolver } from '@hookform/resolvers/zod'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { LoaderCircle } from 'lucide-react'
import { useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { toast } from 'sonner'
import { z } from 'zod'

import { ADMIN_SCREEN_LABELS, describeGrant, GROUP_SCREEN_LABELS, grantReach, roleById, type RoleTemplate } from '@/core/access'
import { useOrg } from '@/core/context'
import { DataTable, EmptyState, PageHeader, RecordDrawer, StatusChip, SummaryFacts, type DataTableColumn } from '@/design/patterns'
import { Button } from '@/design/ui/button'
import { Checkbox } from '@/design/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/design/ui/dialog'
import { Input } from '@/design/ui/input'
import { Label } from '@/design/ui/label'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/design/ui/tabs'
import { describeFailure, grantUserRole, linkUserToStaff, listStaffChoices, listUsers, renameUser, revokeUserGrant, type OrgNodeView, type UserAccountView, type UserGrantView } from '@/data/repositories'
import { Field, FormDialog, SelectField, actionMessage } from '@/modules/shared'

/** "front-desk" becomes "Front desk". Module and data-category slugs have no other names yet. */
const words = (slug: string) => {
  const text = slug.replace(/-/g, ' ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}
const listOf = (values: readonly string[] | '*', all: string, none = 'None') => (values === '*' ? all : values.length === 0 ? none : values.map(words).join(', '))
const countOf = (values: readonly string[] | '*', all: string, one: string) => (values === '*' ? all : `${values.length} ${values.length === 1 ? one : `${one}s`}`)
const kindLabel = (role: RoleTemplate) => (role.kind === 'platform' ? 'Platform' : 'Industry')

function Detail({ label, children }: { label: string; children: string }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-base text-foreground">{children}</dd>
    </div>
  )
}

type UserDialog = 'role' | 'name' | 'staff'

/**
 * Users and roles (spec 8.8): every user with their grants as "role at place",
 * and the role templates. The original lists and changes nothing; here an owner
 * hands a role out, takes one back, names a user and says which staff member
 * they are (apps/api, ADR 0026). The server refuses all of it to anyone else.
 */
export function Users() {
  const org = useOrg()
  const queryClient = useQueryClient()
  const users = useQuery({ queryKey: ['users'], queryFn: listUsers })
  const [userId, setUserId] = useState<string | null>(null)
  const [roleId, setRoleId] = useState<string | null>(null)
  const [dialog, setDialog] = useState<UserDialog | null>(null)
  const [takingBack, setTakingBack] = useState<UserGrantView | null>(null)

  const placeName = (nodeId: string) => org.byId.get(nodeId)?.name ?? 'Unknown place'
  const grantsOf = (user: UserAccountView) => user.grants.map((grant) => describeGrant(grant, placeName(grant.at)))
  const rows = users.data?.users ?? []
  // Only the roles that can be handed out: a template whose screens are not here yet is not offered.
  const offered = (users.data?.roleIds ?? []).map(roleById).filter((entry): entry is RoleTemplate => entry !== undefined)
  const user = rows.find((entry) => entry.id === userId)
  const role = roleId ? roleById(roleId) : undefined
  const holdersOf = (id: string) => rows.filter((entry) => entry.grants.some((grant) => grant.roleId === id))
  const rolesInUse = offered.filter((entry) => holdersOf(entry.id).length > 0)

  /** After a change: the list, and what the signed-in user themselves may see, which the change may have been about. */
  const changed = async () => {
    await queryClient.invalidateQueries({ queryKey: ['users'] })
    await queryClient.invalidateQueries({ queryKey: ['personas'] })
    await queryClient.invalidateQueries({ queryKey: ['organization'] })
  }

  const userColumns: DataTableColumn<UserAccountView>[] = [
    {
      id: 'name',
      header: 'Person',
      sortValue: (entry) => entry.name,
      cell: (entry) => (
        <span className="block min-w-0">
          <span className="block truncate font-medium text-foreground">{entry.name}</span>
          {entry.email && entry.email !== entry.name ? <span className="block truncate text-xs text-muted-foreground">{entry.email}</span> : null}
        </span>
      ),
    },
    {
      id: 'grants',
      header: 'Role at place',
      cell: (entry) =>
        entry.grants.length === 0 ? (
          <span className="text-muted-foreground">No role</span>
        ) : (
          <span className="block whitespace-normal">
            {grantsOf(entry).map((grant) => (
              <span key={grant} className="block">
                {grant}
              </span>
            ))}
          </span>
        ),
    },
    {
      id: 'staff',
      header: 'Staff member',
      hideOnPhone: true,
      cell: (entry) => <span className="text-muted-foreground">{entry.staffMember?.name ?? 'Not a staff member'}</span>,
    },
  ]

  const roleColumns: DataTableColumn<RoleTemplate>[] = [
    { id: 'role', header: 'Role', sortValue: (entry) => entry.label, cell: (entry) => <span className="font-medium text-foreground">{entry.label}</span> },
    { id: 'kind', header: 'Template', sortValue: kindLabel, cell: (entry) => <StatusChip label={kindLabel(entry)} tone={entry.kind === 'platform' ? 'accent' : 'neutral'} /> },
    { id: 'summary', header: 'What it is for', hideOnPhone: true, cell: (entry) => <span className="block max-w-xl whitespace-normal text-muted-foreground">{entry.summary}</span> },
    { id: 'modules', header: 'Modules', hideOnPhone: true, cell: (entry) => countOf(entry.modules, 'All', 'module') },
    { id: 'holders', header: 'Held by', align: 'right', hideOnPhone: true, sortValue: (entry) => holdersOf(entry.id).length, cell: (entry) => holdersOf(entry.id).length },
  ]

  const usersStatus = users.isPending ? 'loading' : users.isError ? 'error' : undefined

  return (
    <div data-slot="users" className="space-y-6">
      <PageHeader title={ADMIN_SCREEN_LABELS.users} context={`${org.root.name} · Administration`} />

      <Tabs defaultValue="users" className="gap-4">
        <TabsList>
          <TabsTrigger value="users" className="px-3">
            Users
          </TabsTrigger>
          <TabsTrigger value="roles" className="px-3">
            Role templates
          </TabsTrigger>
        </TabsList>

        <TabsContent value="users">
          <DataTable
            label="Users"
            rows={rows}
            columns={userColumns}
            getRowId={(entry) => entry.id}
            searchText={(entry) => `${entry.name} ${entry.email ?? ''} ${grantsOf(entry).join(' ')}`}
            searchPlaceholder="Search people, roles or places"
            filters={[
              {
                id: 'role',
                label: 'Role',
                options: rolesInUse.map((entry) => ({ value: entry.id, label: entry.label })),
                matches: (entry, value) => entry.grants.some((grant) => grant.roleId === value),
              },
            ]}
            pageSize={12}
            status={usersStatus}
            error={{ title: 'The users could not be loaded', message: describeFailure(users.error), onRetry: () => void users.refetch() }}
            empty={{ title: 'No users yet', description: 'People appear here once they are added to the organization.' }}
            onRowClick={(entry) => setUserId(entry.id)}
            selectedRowId={userId ?? undefined}
          />
        </TabsContent>

        <TabsContent value="roles">
          <DataTable
            label="Role templates"
            rows={offered}
            columns={roleColumns}
            getRowId={(entry) => entry.id}
            filters={[
              {
                id: 'kind',
                label: 'Template',
                options: [
                  { value: 'platform', label: 'Platform' },
                  { value: 'industry', label: 'Industry' },
                ],
                matches: (entry, value) => entry.kind === value,
              },
            ]}
            pageSize={12}
            status={usersStatus}
            error={{ title: 'The roles could not be loaded', message: describeFailure(users.error), onRetry: () => void users.refetch() }}
            empty={{ title: 'No role templates', description: 'Role templates appear here once they are defined.' }}
            onRowClick={(entry) => setRoleId(entry.id)}
            selectedRowId={roleId ?? undefined}
          />
        </TabsContent>
      </Tabs>

      <RecordDrawer
        open={user !== undefined}
        onOpenChange={(open) => {
          if (!open) setUserId(null)
        }}
        title={user?.name ?? ''}
        subtitle={user?.email && user.email !== user.name ? user.email : undefined}
        summary={
          user ? (
            <SummaryFacts
              facts={[
                { label: 'Signs in as', value: user.email ?? 'Not recorded' },
                { label: 'Roles', value: user.grants.length },
                { label: 'Staff member', value: user.staffMember?.name ?? 'Not a staff member' },
              ]}
            />
          ) : undefined
        }
        tabs={
          user
            ? [
                {
                  id: 'access',
                  label: 'Access',
                  content:
                    user.grants.length === 0 ? (
                      <EmptyState size="sm" title="No role" description="This person can sign in and sees nothing until they are given a role." />
                    ) : (
                      <ul className="divide-y divide-border">
                        {user.grants.map((grant) => {
                          const place = org.byId.get(grant.at)
                          return (
                            <li key={grant.id} className="flex items-start justify-between gap-3 py-2.5">
                              <div className="min-w-0 space-y-0.5">
                                <p className="text-base font-medium text-foreground">{describeGrant(grant, placeName(grant.at))}</p>
                                <p className="text-sm text-muted-foreground">
                                  {place ? `${grantReach(grant, place.kind)}. ` : ''}
                                  {roleById(grant.roleId)?.summary ?? ''}
                                </p>
                              </div>
                              <Button variant="outline" size="sm" onClick={() => setTakingBack(grant)}>
                                Take back
                              </Button>
                            </li>
                          )
                        })}
                      </ul>
                    ),
                },
              ]
            : []
        }
        actions={
          user ? (
            <>
              <Button onClick={() => setDialog('role')}>Add role</Button>
              <Button variant="outline" onClick={() => setDialog('name')}>
                {user.givenName ? 'Rename' : 'Give a name'}
              </Button>
              <Button variant="outline" onClick={() => setDialog('staff')}>
                Link to staff member
              </Button>
            </>
          ) : undefined
        }
      />

      {user ? (
        <>
          <AddRole user={user} roles={offered} open={dialog === 'role'} onOpenChange={(open) => setDialog(open ? 'role' : null)} onDone={changed} />
          <NameUser user={user} open={dialog === 'name'} onOpenChange={(open) => setDialog(open ? 'name' : null)} onDone={changed} />
          <LinkStaff user={user} open={dialog === 'staff'} onOpenChange={(open) => setDialog(open ? 'staff' : null)} onDone={changed} />
          <TakeBack user={user} grant={takingBack} description={takingBack ? describeGrant(takingBack, placeName(takingBack.at)) : ''} onClose={() => setTakingBack(null)} onDone={changed} />
        </>
      ) : null}

      <RecordDrawer
        open={role !== undefined}
        onOpenChange={(open) => {
          if (!open) setRoleId(null)
        }}
        title={role?.label ?? ''}
        subtitle={role ? `${kindLabel(role)} role template` : undefined}
        chip={role ? <StatusChip label={kindLabel(role)} tone={role.kind === 'platform' ? 'accent' : 'neutral'} /> : undefined}
        summary={
          role ? (
            <div className="space-y-3">
              <p className="text-base text-foreground">{role.summary}</p>
              <dl className="space-y-3">
                <Detail label="Modules">{listOf(role.modules, 'Every module of the unit', 'No screen of this app')}</Detail>
                <Detail label="Data categories">{listOf(role.categories, 'Every kind of data')}</Detail>
                <Detail label="May">{listOf(role.actions, 'View, create, edit, approve and manage', 'Nothing in this app')}</Detail>
                <Detail label="Group layer">{role.group?.length ? role.group.map((screen) => GROUP_SCREEN_LABELS[screen]).join(', ') : 'No group screens'}</Detail>
                <Detail label="Administration">{role.admin?.length ? role.admin.map((screen) => ADMIN_SCREEN_LABELS[screen]).join(', ') : 'No administration screens'}</Detail>
              </dl>
            </div>
          ) : undefined
        }
        tabs={
          role
            ? [
                {
                  id: 'holders',
                  label: 'Held by',
                  content:
                    holdersOf(role.id).length === 0 ? (
                      <EmptyState size="sm" title="Nobody holds this role" description="No user of the organization has been given it." />
                    ) : (
                      <ul className="divide-y divide-border">
                        {holdersOf(role.id).map((holder) => (
                          <li key={holder.id} className="py-2.5">
                            <p className="text-base text-foreground">{holder.name}</p>
                            <p className="text-sm text-muted-foreground">
                              {holder.grants
                                .filter((grant) => grant.roleId === role.id)
                                .map((grant) => describeGrant(grant, placeName(grant.at)))
                                .join('; ')}
                            </p>
                          </li>
                        ))}
                      </ul>
                    ),
                },
              ]
            : []
        }
      />
    </div>
  )
}

interface UserDialogProps {
  user: UserAccountView
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Reads again what the change may have altered. */
  onDone: () => Promise<void>
}

/** The organization as a list to choose a place from: each node under what it belongs to. */
function placeOptions(nodes: OrgNodeView[]): { value: string; label: string }[] {
  const INDENT: Record<OrgNodeView['kind'], string> = { group: '', company: '– ', unit: '– – ', outlet: '– – – ' }
  return nodes.map((node) => ({ value: node.id, label: `${INDENT[node.kind]}${node.name}` }))
}

const roleSchema = z.object({
  roleId: z.string().min(1, 'Choose a role.'),
  placeId: z.string().min(1, 'Choose where the role is held.'),
  withOutlets: z.boolean(),
})

/** Hand a role out at a place. Not in the original, which changes nothing. */
function AddRole({ user, roles, open, onOpenChange, onDone }: UserDialogProps & { roles: RoleTemplate[] }) {
  const org = useOrg()
  const form = useForm<z.infer<typeof roleSchema>>({ resolver: zodResolver(roleSchema), defaultValues: { roleId: '', placeId: '', withOutlets: false } })
  const [roleId, placeId, withOutlets] = useWatch({ control: form.control, name: ['roleId', 'placeId', 'withOutlets'] })
  const place = org.byId.get(placeId)
  // "And its outlets" is a question only where there are outlets to reach.
  const hasOutlets = place?.kind === 'unit' && (org.childrenOf.get(place.id) ?? []).some((node) => node.kind === 'outlet')
  const picked = roleById(roleId)
  const set = (name: 'roleId' | 'placeId') => (value: string) => {
    form.setValue(name, value, { shouldValidate: form.formState.isSubmitted })
    if (name === 'placeId') form.setValue('withOutlets', false)
  }

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Add a role for ${user.name}`}
      description="They hold it from their next click. A role at the group reaches every company and venue; at a company, its venues; at a venue, that venue."
      submitLabel="Add role"
      form={form}
      onSubmit={async (values) => {
        const node = org.byId.get(values.placeId)
        if (!node) throw new Error('The place is not in the organization.')
        const kind = node.kind === 'group' ? 'group' : node.kind === 'company' ? 'company' : 'unit'
        const grant = await grantUserRole(user.id, values.roleId, { kind, id: node.id, withOutlets: hasOutlets && values.withOutlets })
        await onDone()
        toast.success(`${user.name} is now ${describeGrant(grant, node.name)}`)
      }}
    >
      <SelectField label="Role" value={roleId} onChange={set('roleId')} options={roles.map((entry) => ({ value: entry.id, label: entry.label }))} error={form.formState.errors.roleId?.message} hint={picked?.summary} />
      <SelectField label="At" value={placeId} onChange={set('placeId')} options={placeOptions(org.nodes)} error={form.formState.errors.placeId?.message} />
      {hasOutlets ? (
        <Label className="flex items-center gap-2 font-normal">
          <Checkbox checked={withOutlets} onCheckedChange={(value) => form.setValue('withOutlets', value === true)} />
          And its outlets
        </Label>
      ) : null}
    </FormDialog>
  )
}

const nameSchema = z.object({ name: z.string().trim().max(120, 'Keep it under 120 characters.') })

/** Give a user a name, or take it away: the address they were added with is then shown. Not in the original. */
function NameUser({ user, open, onOpenChange, onDone }: UserDialogProps) {
  const form = useForm<z.infer<typeof nameSchema>>({ resolver: zodResolver(nameSchema), values: { name: user.givenName ?? '' } })
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={user.givenName ? `Rename ${user.givenName}` : 'Give this person a name'}
      description="The name is shown wherever this person did something. It does not change how they sign in."
      submitLabel="Save name"
      form={form}
      onSubmit={async (values) => {
        const saved = await renameUser(user.id, values.name === '' ? null : values.name)
        await onDone()
        toast.success(values.name === '' ? `The name was removed. ${saved.name} is shown instead.` : `Saved as ${saved.name}`)
      }}
    >
      <Field label="Name" error={form.formState.errors.name?.message} hint="Leave it empty to show the address they sign in with.">
        {(control) => <Input {...control} autoComplete="off" {...form.register('name')} />}
      </Field>
    </FormDialog>
  )
}

const NOBODY = 'nobody'
const staffSchema = z.object({ staffMemberId: z.string().min(1, 'Choose a staff member, or that they are none.') })

/** Say which staff member a user is. Stored and shown; nothing follows from it yet. Not in the original. */
function LinkStaff({ user, open, onOpenChange, onDone }: UserDialogProps) {
  const staff = useQuery({ queryKey: ['users', 'staff-choices'], queryFn: listStaffChoices, enabled: open })
  const form = useForm<z.infer<typeof staffSchema>>({ resolver: zodResolver(staffSchema), values: { staffMemberId: user.staffMember?.id ?? NOBODY } })
  const staffMemberId = useWatch({ control: form.control, name: 'staffMemberId' })
  const options = [{ value: NOBODY, label: 'Not a staff member' }, ...(staff.data ?? []).map((member) => ({ value: member.id, label: member.name }))]
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Which staff member is ${user.name}?`}
      description="A staff member is someone who logs in at a till or a desk with a PIN. One staff member can be one user."
      submitLabel="Save"
      form={form}
      onSubmit={async (values) => {
        const saved = await linkUserToStaff(user.id, values.staffMemberId === NOBODY ? null : values.staffMemberId)
        await onDone()
        toast.success(saved.staffMember ? `${saved.name} is the staff member ${saved.staffMember.name}` : `${saved.name} is not linked to a staff member`)
      }}
    >
      <SelectField
        label="Staff member"
        value={staffMemberId}
        onChange={(value) => form.setValue('staffMemberId', value, { shouldValidate: form.formState.isSubmitted })}
        options={options}
        error={form.formState.errors.staffMemberId?.message}
        hint={staff.isError ? 'The staff could not be loaded. Close this and try again.' : staff.isPending ? 'Loading the staff.' : undefined}
      />
    </FormDialog>
  )
}

/** Ask before a role is taken back: the person loses it at once. Not in the original. */
function TakeBack({ user, grant, description, onClose, onDone }: { user: UserAccountView; grant: UserGrantView | null; description: string; onClose: () => void; onDone: () => Promise<void> }) {
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const close = () => {
    if (busy) return
    setFailure(null)
    onClose()
  }
  const confirm = async () => {
    if (!grant) return
    setBusy(true)
    setFailure(null)
    try {
      await revokeUserGrant(grant.id)
      await onDone()
      toast.success(`${user.name} is no longer ${description}`)
      onClose()
    } catch (error) {
      setFailure(actionMessage(error))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog open={grant !== null} onOpenChange={(open) => (open ? undefined : close())}>
      <DialogContent data-slot="take-back" className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{`Take back ${description}?`}</DialogTitle>
          <DialogDescription>{`${user.name} loses it at their next click. That they held it stays on record.`}</DialogDescription>
        </DialogHeader>
        {failure ? (
          <p role="alert" className="text-sm text-bad">
            {failure}
          </p>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={close} disabled={busy} className="max-md:h-11">
            Keep it
          </Button>
          <Button type="button" variant="destructive" onClick={() => void confirm()} disabled={busy} className="max-md:h-11">
            {busy ? <LoaderCircle className="animate-spin" aria-hidden /> : null}
            Take back
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
