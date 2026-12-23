'use client'

import { useState } from 'react'
import { X, Edit, ShieldAlert, ShieldCheck, ArrowRight } from 'lucide-react'
import { useAuth } from '@/contexts/AuthContext'
import type { TeamMember, TeamRole, UpdateMemberPayload } from '@/types/team'

interface Props {
  member: TeamMember
  members: TeamMember[]
  roles: TeamRole[]
  onClose: () => void
  onUpdate: (id: string, payload: UpdateMemberPayload) => Promise<unknown>
  onAssignRole: (memberId: string, roleId: string) => Promise<unknown>
}

function permissionDiff(fromRole: TeamRole | undefined, toRole: TeamRole | undefined) {
  const from = new Set(fromRole?.permissions ?? [])
  const to = new Set(toRole?.permissions ?? [])
  return {
    added: (toRole?.permissions ?? []).filter((p) => !from.has(p)),
    removed: (fromRole?.permissions ?? []).filter((p) => !to.has(p)),
  }
}

const isAdminRole = (role: TeamRole | undefined) => role?.name?.toUpperCase() === 'ADMIN'

export default function EditMemberModal({ member, members, roles, onClose, onUpdate, onAssignRole }: Props) {
  const { user } = useAuth()
  const [form, setForm] = useState<UpdateMemberPayload>({
    firstName: member.firstName ?? '',
    lastName: member.lastName ?? '',
    status: member.status,
    department: member.department ?? '',
    title: member.title ?? '',
  })
  const [selectedRoleId, setSelectedRoleId] = useState(member.roleId)
  const [view, setView] = useState<'form' | 'confirmRole'>('form')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const currentRole = roles.find((r) => r.id === member.roleId)
  const nextRole = roles.find((r) => r.id === selectedRoleId)
  const roleChanged = selectedRoleId !== member.roleId
  const { added, removed } = permissionDiff(currentRole, nextRole)

  const isSelf = member.userId === user?.id
  const isSelfDemotion = isSelf && roleChanged && removed.length > 0

  const remainingOtherActiveAdmins = members.filter(
    (m) => m.id !== member.id && m.status === 'ACTIVE' && isAdminRole(m.role),
  ).length
  const isLastAdminDemotion =
    member.status === 'ACTIVE' &&
    isAdminRole(currentRole) &&
    roleChanged &&
    !isAdminRole(nextRole) &&
    remainingOtherActiveAdmins === 0

  const applyUpdate = async () => {
    setSubmitting(true)
    setError(null)
    try {
      await onUpdate(member.id, form)
      if (roleChanged) {
        await onAssignRole(member.id, selectedRoleId)
      }
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update member')
      setSubmitting(false)
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    if (roleChanged) {
      // A role change gets its own explicit confirmation step — it never
      // applies silently as a side effect of saving other profile fields.
      setView('confirmRole')
      return
    }
    await applyUpdate()
  }

  if (view === 'confirmRole') {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm">
        <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-2xl w-full max-w-lg mx-4 p-6">
          <div className="flex items-center justify-between mb-6">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-amber-100 dark:bg-amber-900/30 rounded-lg">
                <ShieldAlert className="text-amber-600" size={20} />
              </div>
              <h2 className="text-xl font-bold text-gray-900 dark:text-white">Confirm Role Change</h2>
            </div>
            <button onClick={onClose} className="p-2 hover:bg-gray-100 dark:hover:bg-gray-800 rounded-lg">
              <X size={20} />
            </button>
          </div>

          {error && (
            <div className="mb-4 p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg text-red-700 dark:text-red-400 text-sm">
              {error}
            </div>
          )}

          <div className="flex items-center gap-3 mb-5 text-sm font-medium text-gray-900 dark:text-white">
            <span className="px-2 py-1 rounded bg-gray-100 dark:bg-gray-800">{currentRole?.name ?? '—'}</span>
            <ArrowRight size={16} className="text-gray-400" />
            <span className="px-2 py-1 rounded bg-blue-100 dark:bg-blue-900/30 text-corporate-blue">{nextRole?.name ?? '—'}</span>
          </div>

          {added.length > 0 && (
            <div className="mb-4">
              <div className="flex items-center gap-1.5 text-sm font-medium text-green-700 dark:text-green-400 mb-2">
                <ShieldCheck size={14} /> Permissions gained ({added.length})
              </div>
              <div className="flex flex-wrap gap-1">
                {added.map((p) => (
                  <span key={p} className="px-2 py-0.5 bg-green-100 dark:bg-green-900/30 text-green-800 dark:text-green-300 rounded text-xs">
                    {p}
                  </span>
                ))}
              </div>
            </div>
          )}

          {removed.length > 0 && (
            <div className="mb-4">
              <div className="flex items-center gap-1.5 text-sm font-medium text-red-700 dark:text-red-400 mb-2">
                <ShieldAlert size={14} /> Permissions removed ({removed.length})
              </div>
              <div className="flex flex-wrap gap-1">
                {removed.map((p) => (
                  <span key={p} className="px-2 py-0.5 bg-red-100 dark:bg-red-900/30 text-red-800 dark:text-red-300 rounded text-xs">
                    {p}
                  </span>
                ))}
              </div>
            </div>
          )}

          {added.length === 0 && removed.length === 0 && (
            <p className="text-sm text-gray-500 dark:text-gray-400 mb-4">This role has the same permissions.</p>
          )}

          {isLastAdminDemotion && (
            <div className="mb-4 p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg text-red-700 dark:text-red-400 text-sm">
              This is the last active admin on the team. Promote another member to Admin before changing this role.
            </div>
          )}

          {!isLastAdminDemotion && isSelfDemotion && (
            <div className="mb-4 p-3 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg text-amber-700 dark:text-amber-400 text-sm">
              You are removing your own access to the permissions listed above. You may not be able to undo this yourself.
            </div>
          )}

          {!isLastAdminDemotion && added.length > 0 && (
            <div className="mb-4 p-3 bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg text-blue-700 dark:text-blue-400 text-sm">
              This is a privilege increase — {member.firstName ?? member.email} will gain the permissions listed above.
            </div>
          )}

          <div className="flex gap-3 pt-2">
            <button type="button" onClick={() => setView('form')} className="flex-1 corporate-btn-secondary py-2">
              Back
            </button>
            <button
              type="button"
              onClick={applyUpdate}
              disabled={submitting || isLastAdminDemotion}
              className="flex-1 corporate-btn-primary py-2 disabled:opacity-50"
            >
              {submitting ? 'Saving...' : 'Confirm Role Change'}
            </button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm">
      <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-2xl w-full max-w-lg mx-4 p-6">
        <div className="flex items-center justify-between mb-6">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-blue-100 dark:bg-blue-900/30 rounded-lg">
              <Edit className="text-corporate-blue" size={20} />
            </div>
            <h2 className="text-xl font-bold text-gray-900 dark:text-white">Edit Member</h2>
          </div>
          <button onClick={onClose} className="p-2 hover:bg-gray-100 dark:hover:bg-gray-800 rounded-lg">
            <X size={20} />
          </button>
        </div>

        {error && (
          <div className="mb-4 p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg text-red-700 dark:text-red-400 text-sm">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">First Name</label>
              <input
                type="text"
                value={form.firstName}
                onChange={(e) => setForm({ ...form, firstName: e.target.value })}
                className="w-full px-3 py-2 bg-gray-100 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-corporate-blue"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Last Name</label>
              <input
                type="text"
                value={form.lastName}
                onChange={(e) => setForm({ ...form, lastName: e.target.value })}
                className="w-full px-3 py-2 bg-gray-100 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-corporate-blue"
              />
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Role</label>
            <select
              value={selectedRoleId}
              onChange={(e) => setSelectedRoleId(e.target.value)}
              className="w-full px-3 py-2 bg-gray-100 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-corporate-blue"
            >
              {roles.map((r) => (
                <option key={r.id} value={r.id}>{r.name}</option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Department</label>
              <input
                type="text"
                value={form.department}
                onChange={(e) => setForm({ ...form, department: e.target.value })}
                className="w-full px-3 py-2 bg-gray-100 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-corporate-blue"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Title</label>
              <input
                type="text"
                value={form.title}
                onChange={(e) => setForm({ ...form, title: e.target.value })}
                className="w-full px-3 py-2 bg-gray-100 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-corporate-blue"
              />
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Status</label>
            <select
              value={form.status}
              onChange={(e) => setForm({ ...form, status: e.target.value as UpdateMemberPayload['status'] })}
              className="w-full px-3 py-2 bg-gray-100 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-corporate-blue"
            >
              <option value="ACTIVE">Active</option>
              <option value="PENDING">Pending</option>
              <option value="INACTIVE">Inactive</option>
            </select>
          </div>

          <div className="flex gap-3 pt-2">
            <button type="button" onClick={onClose} className="flex-1 corporate-btn-secondary py-2">Cancel</button>
            <button type="submit" disabled={submitting} className="flex-1 corporate-btn-primary py-2 disabled:opacity-50">
              {submitting ? 'Saving...' : roleChanged ? 'Review Role Change' : 'Save Changes'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
