'use client';

import { useEffect, useState } from 'react';
import { X, Loader2, Plus, Pencil } from 'lucide-react';
import { useStore } from '@/lib/store/store';
import { showToast } from '@/components/ui/Toast';
import type { Project, ProjectCreateRequest } from '@/lib/store/projects/projects.types';

interface CreateProjectModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** When provided, the modal edits this project instead of creating a new one. */
  project?: Project;
  /** Called after a successful edit, so the caller can refresh its own view of the project. */
  onSaved?: () => void;
}

const PROJECT_TYPES = [
  'Reforestation',
  'Agroforestry',
  'Blue Carbon',
  'Regenerative Farming',
  'REDD+',
  'Afforestation',
];

const PROJECT_ICONS = ['🌳', '🌾', '🌊', '🪴', '🏔️', '🎋', '🌿', '🌱'];

const emptyFormData = (): ProjectCreateRequest => ({
  name: '',
  type: PROJECT_TYPES[0],
  location: '',
  area: 0,
  start_date: '',
  farmers: 0,
  carbon_credits: 0,
  progress: 0,
  icon: '🌳',
  status: 'pending',
});

const formDataFromProject = (project: Project): ProjectCreateRequest => ({
  name: project.name,
  type: project.type,
  location: project.location,
  area: project.area,
  start_date: project.start_date ? project.start_date.slice(0, 10) : '',
  farmers: project.farmers,
  carbon_credits: project.carbon_credits,
  progress: project.progress,
  icon: project.icon,
  status: project.status,
});

const CreateProjectModal = ({ isOpen, onClose, project, onSaved }: CreateProjectModalProps) => {
  const isEditMode = Boolean(project);
  const createProject = useStore((state) => state.createProject);
  const updateProject = useStore((state) => state.updateProject);
  const isCreating = useStore((state) => state.loading.isCreating);
  const isUpdating = useStore((state) => state.loading.isUpdating);
  const isSaving = isEditMode ? isUpdating : isCreating;

  const [formData, setFormData] = useState<ProjectCreateRequest>(() =>
    project ? formDataFromProject(project) : emptyFormData()
  );

  const [validationErrors, setValidationErrors] = useState<
    Record<string, string>
  >({});

  useEffect(() => {
    if (isOpen) {
      setFormData(project ? formDataFromProject(project) : emptyFormData());
      setValidationErrors({});
    }
  }, [isOpen, project]);

  if (!isOpen) return null;

  const validate = (): boolean => {
    const errors: Record<string, string> = {};

    if (!formData.name.trim()) {
      errors.name = 'Project name is required';
    }
    if (!formData.location.trim()) {
      errors.location = 'Location is required';
    }
    if (!formData.area || formData.area <= 0) {
      errors.area = 'Area must be greater than 0';
    }

    setValidationErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!validate()) return;

    if (isEditMode && project) {
      // updateProject already shows its own success/error toast.
      const result = await updateProject(project.id, formData);
      if (result) {
        onSaved?.();
        onClose();
      }
      return;
    }

    const result = await createProject(formData);

    if (result) {
      showToast('success', `Project "${result.name}" created successfully!`);
      setFormData(emptyFormData());
      setValidationErrors({});
      onClose();
    } else {
      showToast('error', 'Failed to create project. Please try again.');
    }
  };

  const updateField = (field: string, value: string | number) => {
    setFormData((prev) => ({ ...prev, [field]: value }));
    // Clear validation error for this field
    if (validationErrors[field]) {
      setValidationErrors((prev) => {
        const next = { ...prev };
        delete next[field];
        return next;
      });
    }
  };

  return (
    <div 
      className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="modal-title"
    >
      {/* Backdrop */}
      <div
        className="absolute inset-0 bg-black/50 backdrop-blur-sm"
        onClick={onClose}
        role="presentation"
        aria-hidden="true"
      />

      {/* Modal */}
      <div className="relative bg-white rounded-2xl w-full max-w-2xl shadow-2xl animate-fadeIn my-8 mx-4 max-h-[90vh] overflow-y-auto">
        {/* Header */}
        <div className="sticky top-0 bg-white rounded-t-2xl px-6 py-4 border-b border-gray-200 flex items-center justify-between z-10">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-xl bg-emerald-100" aria-hidden="true">
              {isEditMode ? (
                <Pencil className="w-5 h-5 text-emerald-600" />
              ) : (
                <Plus className="w-5 h-5 text-emerald-600" />
              )}
            </div>
            <h2 id="modal-title" className="text-xl font-bold text-gray-900">
              {isEditMode ? 'Edit Project' : 'Create New Project'}
            </h2>
          </div>
          <button
            onClick={onClose}
            className="text-gray-400 hover:text-gray-600"
            aria-label="Close dialog"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit} className="p-6 space-y-5" aria-label={isEditMode ? 'Edit project form' : 'Create new project form'}>
          {/* Project Name */}
          <div>
            <label htmlFor="project-name" className="block text-sm font-medium text-gray-700 mb-1">
              Project Name <span aria-hidden="true" className="text-red-500">*</span>
            </label>
            <input
              id="project-name"
              type="text"
              value={formData.name}
              onChange={(e) => updateField('name', e.target.value)}
              placeholder="e.g., Amazon Rainforest Restoration"
              className={`w-full px-4 py-2.5 border rounded-xl focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none transition-colors ${
                validationErrors.name ? 'border-red-300' : 'border-gray-300'
              }`}
              aria-required="true"
              aria-invalid={!!validationErrors.name}
              aria-describedby={validationErrors.name ? 'project-name-error' : undefined}
            />
            {validationErrors.name && (
              <p id="project-name-error" className="text-sm text-red-500 mt-1" role="alert">
                {validationErrors.name}
              </p>
            )}
          </div>

          {/* Type & Icon */}
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label htmlFor="project-type" className="block text-sm font-medium text-gray-700 mb-1">
                Project Type <span aria-hidden="true" className="text-red-500">*</span>
              </label>
              <select
                id="project-type"
                value={formData.type}
                onChange={(e) => updateField('type', e.target.value)}
                className="w-full px-4 py-2.5 border border-gray-300 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none"
                aria-required="true"
              >
                {PROJECT_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {type}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <fieldset>
                <legend className="block text-sm font-medium text-gray-700 mb-1">
                  Icon
                </legend>
                <div className="flex flex-wrap gap-2" role="group" aria-label="Select project icon">
                  {PROJECT_ICONS.map((icon) => (
                    <button
                      key={icon}
                      type="button"
                      onClick={() => updateField('icon', icon)}
                      className={`w-10 h-10 rounded-lg text-xl flex items-center justify-center transition-colors ${
                        formData.icon === icon
                          ? 'bg-emerald-100 ring-2 ring-emerald-500'
                          : 'bg-gray-100 hover:bg-gray-200'
                      }`}
                      aria-label={`Select ${icon} icon`}
                      aria-pressed={formData.icon === icon}
                    >
                      <span aria-hidden="true">{icon}</span>
                    </button>
                  ))}
                </div>
              </fieldset>
            </div>
          </div>

          {/* Location */}
          <div>
            <label htmlFor="project-location" className="block text-sm font-medium text-gray-700 mb-1">
              Location <span aria-hidden="true" className="text-red-500">*</span>
            </label>
            <input
              id="project-location"
              type="text"
              value={formData.location}
              onChange={(e) => updateField('location', e.target.value)}
              placeholder="e.g., Amazon Basin, Brazil"
              className={`w-full px-4 py-2.5 border rounded-xl focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none transition-colors ${
                validationErrors.location
                  ? 'border-red-300'
                  : 'border-gray-300'
              }`}
              aria-required="true"
              aria-invalid={!!validationErrors.location}
              aria-describedby={validationErrors.location ? 'project-location-error' : undefined}
            />
            {validationErrors.location && (
              <p id="project-location-error" className="text-sm text-red-500 mt-1" role="alert">
                {validationErrors.location}
              </p>
            )}
          </div>

          {/* Area & Start Date */}
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label htmlFor="project-area" className="block text-sm font-medium text-gray-700 mb-1">
                Area (hectares) <span aria-hidden="true" className="text-red-500">*</span>
              </label>
              <input
                id="project-area"
                type="number"
                step="0.1"
                min="0"
                value={formData.area || ''}
                onChange={(e) =>
                  updateField('area', parseFloat(e.target.value) || 0)
                }
                placeholder="0.0"
                className={`w-full px-4 py-2.5 border rounded-xl focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none transition-colors ${
                  validationErrors.area ? 'border-red-300' : 'border-gray-300'
                }`}
                aria-required="true"
                aria-invalid={!!validationErrors.area}
                aria-describedby={validationErrors.area ? 'project-area-error' : undefined}
              />
              {validationErrors.area && (
                <p id="project-area-error" className="text-sm text-red-500 mt-1" role="alert">
                  {validationErrors.area}
                </p>
              )}
            </div>
            <div>
              <label htmlFor="project-start-date" className="block text-sm font-medium text-gray-700 mb-1">
                Start Date
              </label>
              <input
                id="project-start-date"
                type="date"
                value={formData.start_date || ''}
                onChange={(e) => updateField('start_date', e.target.value)}
                className="w-full px-4 py-2.5 border border-gray-300 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none"
              />
            </div>
          </div>

          {/* Farmers & Status */}
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label htmlFor="project-farmers" className="block text-sm font-medium text-gray-700 mb-1">
                Number of Farmers
              </label>
              <input
                id="project-farmers"
                type="number"
                min="0"
                value={formData.farmers || ''}
                onChange={(e) =>
                  updateField('farmers', parseInt(e.target.value) || 0)
                }
                placeholder="0"
                className="w-full px-4 py-2.5 border border-gray-300 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none"
              />
            </div>
            <div>
              <label htmlFor="project-status" className="block text-sm font-medium text-gray-700 mb-1">
                Status
              </label>
              <select
                id="project-status"
                value={formData.status || 'pending'}
                onChange={(e) => updateField('status', e.target.value)}
                className="w-full px-4 py-2.5 border border-gray-300 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none"
              >
                <option value="pending">Pending</option>
                <option value="active">Active</option>
                <option value="completed">Completed</option>
              </select>
            </div>
          </div>

          {/* Submit */}
          <div className="flex gap-3 pt-4 border-t border-gray-200">
            <button
              type="button"
              onClick={onClose}
              disabled={isSaving}
              className="flex-1 py-2.5 px-4 border border-gray-300 text-gray-700 rounded-xl font-medium hover:bg-gray-50 transition-colors disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSaving}
              className="flex-1 py-2.5 px-4 bg-linear-to-r from-emerald-500 to-teal-600 text-white rounded-xl font-medium hover:opacity-90 transition-opacity flex items-center justify-center gap-2 disabled:opacity-50"
              aria-busy={isSaving}
            >
              {isSaving ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                  <span>{isEditMode ? 'Saving...' : 'Creating...'}</span>
                </>
              ) : isEditMode ? (
                <>
                  <Pencil className="w-4 h-4" aria-hidden="true" />
                  <span>Save Changes</span>
                </>
              ) : (
                <>
                  <Plus className="w-4 h-4" aria-hidden="true" />
                  <span>Create Project</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export default CreateProjectModal;
