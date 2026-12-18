package inventory

import (
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

// AssetStatus mirrors the Soroban contract's AssetStatus enum
type AssetStatus string

const (
	StatusIssued      AssetStatus = "Issued"
	StatusListed      AssetStatus = "Listed"
	StatusLocked      AssetStatus = "Locked"
	StatusRetired     AssetStatus = "Retired"
	StatusInvalidated AssetStatus = "Invalidated"
)

// ProjectCreditCache stores cached on-chain credit data
type ProjectCreditCache struct {
	ID            uuid.UUID   `json:"id" gorm:"type:uuid;primaryKey;default:gen_random_uuid()"`
	ProjectID     uuid.UUID   `json:"project_id" gorm:"type:uuid;not null;index"`
	TokenID       uint32      `json:"token_id" gorm:"not null"`
	OwnerAddress  string      `json:"owner_address" gorm:"size:56;not null"`
	Status        AssetStatus `json:"status" gorm:"size:20"`
	VintageYear   uint64      `json:"vintage_year"`
	MethodologyID uint32      `json:"methodology_id"`
	QualityScore  int64       `json:"quality_score"`
	IsBurned      bool        `json:"is_burned" gorm:"default:false"`
	LastSynced    time.Time   `json:"last_synced" gorm:"default:now()"`
	// ExpiresAt is computed at write time as LastSynced + cacheTTL.
	// Rows with ExpiresAt <= now (or zero value) are considered expired and
	// must never be served as fresh. Indexed for efficient expiry purges.
	ExpiresAt time.Time `json:"expires_at" gorm:"index:idx_project_credit_cache_expires_at"`
	CreatedAt time.Time `json:"created_at"`
	UpdatedAt time.Time `json:"updated_at"`
}

// IsExpired reports whether the cached row is expired relative to now.
// A zero ExpiresAt is treated as expired so pre-migration rows without an
// expiry are never silently served as current.
func (c *ProjectCreditCache) IsExpired(now time.Time) bool {
	if c.ExpiresAt.IsZero() {
		return true
	}
	return !c.ExpiresAt.After(now)
}

func (c *ProjectCreditCache) BeforeCreate(tx *gorm.DB) (err error) {
	if c.ID == uuid.Nil {
		c.ID = uuid.New()
	}
	return nil
}

func (ProjectCreditCache) TableName() string {
	return "project_credit_cache"
}

// CreditMetadata represents on-chain carbon asset metadata
type CreditMetadata struct {
	ProjectID     string `json:"project_id"`
	VintageYear   uint64 `json:"vintage_year"`
	MethodologyID uint32 `json:"methodology_id"`
	GeoHash       string `json:"geo_hash"`
	IsMock        bool   `json:"is_mock,omitempty"`
}

// Credit represents a single carbon credit with full details
type Credit struct {
	TokenID      uint32         `json:"token_id"`
	Owner        string         `json:"owner"`
	Status       AssetStatus    `json:"status"`
	QualityScore int64          `json:"quality_score"`
	IsBurned     bool           `json:"is_burned"`
	Metadata     CreditMetadata `json:"metadata"`
}

// InventorySummary provides aggregate credit statistics
type InventorySummary struct {
	ProjectID      uuid.UUID `json:"project_id"`
	TotalCredits   int64     `json:"total_credits"`
	ActiveCredits  int64     `json:"active_credits"`
	RetiredCredits int64     `json:"retired_credits"`
	LockedCredits  int64     `json:"locked_credits"`
	ListedCredits  int64     `json:"listed_credits"`
	LastSynced     time.Time `json:"last_synced"`
	IsMock         bool      `json:"is_mock,omitempty"`
}

// CreditListResponse wraps a paginated list of credits
type CreditListResponse struct {
	Credits    []Credit  `json:"credits"`
	Total      int64     `json:"total"`
	Limit      int       `json:"limit"`
	Offset     int       `json:"offset"`
	LastSynced time.Time `json:"last_synced"`
	IsMock     bool      `json:"is_mock,omitempty"`
}

// CreditDetailResponse provides full credit details
type CreditDetailResponse struct {
	TokenID      uint32         `json:"token_id"`
	Owner        string         `json:"owner"`
	Status       AssetStatus    `json:"status"`
	QualityScore int64          `json:"quality_score"`
	IsBurned     bool           `json:"is_burned"`
	Metadata     CreditMetadata `json:"metadata"`
	LastSynced   time.Time      `json:"last_synced"`
	IsMock       bool           `json:"is_mock,omitempty"`
}

// SyncStatus represents the sync state of the cache
type SyncStatus struct {
	ProjectID       uuid.UUID `json:"project_id"`
	LastSyncedAt    time.Time `json:"last_synced_at"`
	TokenCount      int64     `json:"token_count"`
	SyncInProgress  bool      `json:"sync_in_progress"`
	LastSyncError   string    `json:"last_sync_error,omitempty"`
}
