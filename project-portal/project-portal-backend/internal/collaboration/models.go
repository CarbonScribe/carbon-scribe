package collaboration

import (
	"time"

	"carbon-scribe/project-portal/project-portal-backend/internal/auth"
	"carbon-scribe/project-portal/project-portal-backend/internal/project"
	"gorm.io/gorm"
)

// Role definitions
const (
	RoleOwner       = "Owner"
	RoleManager     = "Manager"
	RoleContributor = "Contributor"
	RoleViewer      = "Viewer"
)

// ProjectMember represents a user's membership in a project
type ProjectMember struct {
	ID          string         `gorm:"primaryKey;type:uuid;default:gen_random_uuid()" json:"id"`
	ProjectID   string         `gorm:"type:uuid;index;index:idx_project_members_project_user,priority:1;not null" json:"project_id"`
	UserID      string         `gorm:"type:uuid;index;index:idx_project_members_project_user,priority:2;not null" json:"user_id"`
	Role        string         `gorm:"not null" json:"role"`
	Permissions []string       `gorm:"type:text[]" json:"permissions"`
	JoinedAt    time.Time      `json:"joined_at"`
	UpdatedAt   time.Time      `json:"updated_at"`
	DeletedAt   gorm.DeletedAt `gorm:"index" json:"-"`

	// Associations (FK constraints)
	Project *project.Project `gorm:"foreignKey:ProjectID;references:ID;constraint:OnUpdate:CASCADE,OnDelete:CASCADE" json:"-"`
	User    *auth.User       `gorm:"foreignKey:UserID;references:ID;constraint:OnUpdate:CASCADE,OnDelete:CASCADE" json:"-"`
}

// ProjectInvitation represents a pending invitation
type ProjectInvitation struct {
	ID          string         `gorm:"primaryKey;type:uuid;default:gen_random_uuid()" json:"id"`
	ProjectID   string         `gorm:"type:uuid;index;not null" json:"project_id"`
	Email       string         `gorm:"index;not null" json:"email"`
	Role        string         `gorm:"not null" json:"role"`
	Token       string         `gorm:"uniqueIndex;not null" json:"-"`
	Status      string         `gorm:"default:'pending';index" json:"status"` // pending, accepted, declined, cancelled, expired
	ExpiresAt   time.Time      `json:"expires_at"`
	ResentAt    *time.Time     `json:"resent_at,omitempty"`
	ResentCount int            `gorm:"default:0" json:"resent_count"`
	CreatedAt   time.Time      `json:"created_at"`
	UpdatedAt   time.Time      `json:"updated_at"`
	DeletedAt   gorm.DeletedAt `gorm:"index" json:"-"`

	// Associations (FK constraints)
	Project *project.Project `gorm:"foreignKey:ProjectID;references:ID;constraint:OnUpdate:CASCADE,OnDelete:CASCADE" json:"-"`
}

type CreateCommentRequest struct {
	ProjectID   string         `json:"project_id" binding:"required"`
	ResourceID  *string        `json:"resource_id,omitempty"`
	ParentID    *string        `json:"parent_id,omitempty"`
	Content     string         `json:"content" binding:"required"`
	Mentions    []string       `json:"mentions"`
	Attachments []string       `json:"attachments"`
	Location    map[string]any `json:"location,omitempty"`
}

type CreateTaskRequest struct {
	ProjectID   string     `json:"project_id" binding:"required"`
	AssignedTo  *string    `json:"assigned_to,omitempty"`
	Title       string     `json:"title" binding:"required"`
	Description string     `json:"description"`
	Status      string     `json:"status"`
	Priority    string     `json:"priority"`
	DueDate     *time.Time `json:"due_date,omitempty"`
}

type CreateResourceRequest struct {
	ProjectID string         `json:"project_id" binding:"required"`
	Type      string         `json:"type" binding:"required"`
	Name      string         `json:"name" binding:"required"`
	URL       string         `json:"url,omitempty"`
	Metadata  map[string]any `json:"metadata"`
}

// ActivityLog represents an event in the project
type ActivityLog struct {
	ID        string         `gorm:"primaryKey;type:uuid;default:gen_random_uuid()" json:"id"`
	ProjectID string         `gorm:"type:uuid;index;not null" json:"project_id"`
	UserID    string         `gorm:"type:uuid;index;default:null" json:"user_id,omitempty"` // Nullable for system events
	Type      string         `gorm:"index;not null" json:"type"`                            // system, user, automated, alert
	Action    string         `gorm:"not null" json:"action"`                                // e.g., "upload_document", "status_change"
	Metadata  map[string]any `gorm:"serializer:json" json:"metadata"`
	CreatedAt time.Time      `gorm:"index" json:"created_at"`

	// Associations (FK constraints)
	Project *project.Project `gorm:"foreignKey:ProjectID;references:ID;constraint:OnUpdate:CASCADE,OnDelete:CASCADE" json:"-"`
	User    *auth.User       `gorm:"foreignKey:UserID;references:ID;constraint:OnUpdate:CASCADE,OnDelete:SET NULL" json:"-"`
}

// Comment represents a comment on a project or resource
type Comment struct {
	ID         string  `gorm:"primaryKey;type:uuid;default:gen_random_uuid()" json:"id"`
	ProjectID  string  `gorm:"type:uuid;index;not null" json:"project_id"`
	UserID     string  `gorm:"type:uuid;index;not null" json:"user_id"`
	ResourceID *string `gorm:"index" json:"resource_id,omitempty"` // Optional link to specific resource
	ParentID   *string `gorm:"index" json:"parent_id,omitempty"`   // For threading
	// Depth is the comment's distance from its thread root (root = 0, each
	// reply is its parent's depth + 1), capped at GetMaxCommentDepth (#898).
	Depth       int            `gorm:"default:0" json:"depth"`
	Content     string         `gorm:"type:text;not null" json:"content"`
	Mentions    []string       `gorm:"type:text[]" json:"mentions"`               // Array of User IDs
	Attachments []string       `gorm:"type:text[]" json:"attachments"`            // Array of URLs
	Location    map[string]any `gorm:"serializer:json" json:"location,omitempty"` // For map coordinates/annotations
	IsResolved  bool           `gorm:"default:false" json:"is_resolved"`
	ResolvedBy  *string        `json:"resolved_by,omitempty"`
	ResolvedAt  *time.Time     `json:"resolved_at,omitempty"`
	CreatedAt   time.Time      `json:"created_at"`
	UpdatedAt   time.Time      `json:"updated_at"`
	DeletedAt   gorm.DeletedAt `gorm:"index" json:"-"`

	// Associations (FK constraints)
	Project *project.Project `gorm:"foreignKey:ProjectID;references:ID;constraint:OnUpdate:CASCADE,OnDelete:CASCADE" json:"-"`
	User    *auth.User       `gorm:"foreignKey:UserID;references:ID;constraint:OnUpdate:CASCADE,OnDelete:CASCADE" json:"-"`
}

// Task represents a unit of work
type Task struct {
	ID          string         `gorm:"primaryKey;type:uuid;default:gen_random_uuid()" json:"id"`
	ProjectID   string         `gorm:"type:uuid;index;not null" json:"project_id"`
	AssignedTo  *string        `gorm:"type:uuid;index" json:"assigned_to,omitempty"`
	CreatedBy   string         `gorm:"type:uuid;not null" json:"created_by"`
	Title       string         `gorm:"not null" json:"title"`
	Description string         `gorm:"type:text" json:"description"`
	Status      string         `gorm:"index;default:'todo'" json:"status"` // todo, in_progress, review, done
	Priority    string         `gorm:"default:'medium'" json:"priority"`   // low, medium, high, urgent
	DueDate     *time.Time     `gorm:"index" json:"due_date,omitempty"`
	TimeLogged  int64          `gorm:"default:0" json:"time_logged"` // in seconds
	CreatedAt   time.Time      `json:"created_at"`
	UpdatedAt   time.Time      `json:"updated_at"`
	DeletedAt   gorm.DeletedAt `gorm:"index" json:"-"`

	// Associations (FK constraints)
	Project  *project.Project `gorm:"foreignKey:ProjectID;references:ID;constraint:OnUpdate:CASCADE,OnDelete:CASCADE" json:"-"`
	Assignee *auth.User       `gorm:"foreignKey:AssignedTo;references:ID;constraint:OnUpdate:CASCADE,OnDelete:SET NULL" json:"-"`
	Creator  *auth.User       `gorm:"foreignKey:CreatedBy;references:ID;constraint:OnUpdate:CASCADE,OnDelete:CASCADE" json:"-"`
}

// TaskDependency represents a relationship between tasks
type TaskDependency struct {
	ID              string `gorm:"primaryKey;type:uuid;default:gen_random_uuid()" json:"id"`
	TaskID          string `gorm:"type:uuid;index;not null" json:"task_id"`
	DependsOnTaskID string `gorm:"type:uuid;index;not null" json:"depends_on_task_id"`
	Type            string `gorm:"default:'blocking'" json:"type"`

	// Associations (FK constraints)
	Task          *Task `gorm:"foreignKey:TaskID;references:ID;constraint:OnUpdate:CASCADE,OnDelete:CASCADE" json:"-"`
	DependsOnTask *Task `gorm:"foreignKey:DependsOnTaskID;references:ID;constraint:OnUpdate:CASCADE,OnDelete:CASCADE" json:"-"`
}

// SharedResource represents a file, link, or equipment
type SharedResource struct {
	ID         string         `gorm:"primaryKey;type:uuid;default:gen_random_uuid()" json:"id"`
	ProjectID  string         `gorm:"type:uuid;index;not null" json:"project_id"`
	Type       string         `gorm:"not null" json:"type"` // document, equipment, contact, template, link
	Name       string         `gorm:"not null" json:"name"`
	URL        string         `json:"url,omitempty"`
	Metadata   map[string]any `gorm:"serializer:json" json:"metadata"`
	UploadedBy string         `gorm:"type:uuid;default:null" json:"uploaded_by"`
	CreatedAt  time.Time      `json:"created_at"`
	UpdatedAt  time.Time      `json:"updated_at"`
	DeletedAt  gorm.DeletedAt `gorm:"index" json:"-"`

	// Associations (FK constraints)
	Project  *project.Project `gorm:"foreignKey:ProjectID;references:ID;constraint:OnUpdate:CASCADE,OnDelete:CASCADE" json:"-"`
	Uploader *auth.User       `gorm:"foreignKey:UploadedBy;references:ID;constraint:OnUpdate:CASCADE,OnDelete:SET NULL" json:"-"`
}

// PaginationMeta holds pagination metadata for list endpoints
type PaginationMeta struct {
	Total          int  `json:"total"`
	Limit          int  `json:"limit"`
	Offset         int  `json:"offset"`
	NextOffset     *int `json:"next_offset,omitempty"`
	PreviousOffset *int `json:"previous_offset,omitempty"`
}

// ResourceBooking represents a reservation for a shared resource (e.g. equipment)
type ResourceBooking struct {
	ID         string    `gorm:"primaryKey;type:uuid;default:gen_random_uuid()" json:"id"`
	ResourceID string    `gorm:"type:uuid;index;not null" json:"resource_id"`
	BookedBy   string    `gorm:"type:uuid;index;not null" json:"booked_by"`
	StartTime  time.Time `gorm:"index;not null" json:"start_time"`
	EndTime    time.Time `gorm:"index;not null" json:"end_time"`
	Status     string    `gorm:"default:'confirmed'" json:"status"`
	CreatedAt  time.Time `json:"created_at"`

	// Associations (FK constraints)
	Resource *SharedResource `gorm:"foreignKey:ResourceID;references:ID;constraint:OnUpdate:CASCADE,OnDelete:CASCADE" json:"-"`
	Booker   *auth.User      `gorm:"foreignKey:BookedBy;references:ID;constraint:OnUpdate:CASCADE,OnDelete:CASCADE" json:"-"`
}
