package health

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/datatypes"
	"gorm.io/gorm"
)

// fakeReportsRepository is a minimal in-memory Repository used to test the
// daily report listing/download behavior introduced for #902, without
// needing a real database.
type fakeReportsRepository struct {
	snapshots []SystemStatusSnapshot
}

func (f *fakeReportsRepository) CreateSystemMetric(ctx context.Context, metric *SystemMetric) error {
	return errors.New("not implemented")
}
func (f *fakeReportsRepository) QuerySystemMetrics(ctx context.Context, query MetricQuery) ([]SystemMetric, error) {
	return nil, errors.New("not implemented")
}
func (f *fakeReportsRepository) PingDB(ctx context.Context) error { return nil }
func (f *fakeReportsRepository) ListServiceHealthChecks(ctx context.Context) ([]ServiceHealthCheck, error) {
	return nil, errors.New("not implemented")
}
func (f *fakeReportsRepository) CreateServiceHealthCheck(ctx context.Context, check *ServiceHealthCheck) error {
	return errors.New("not implemented")
}
func (f *fakeReportsRepository) GetServiceHealthCheckByName(ctx context.Context, serviceName string) (*ServiceHealthCheck, error) {
	return nil, errors.New("not implemented")
}
func (f *fakeReportsRepository) UpdateServiceHealthCheck(ctx context.Context, check *ServiceHealthCheck) error {
	return errors.New("not implemented")
}
func (f *fakeReportsRepository) GetSystemAlertByID(ctx context.Context, id string) (*SystemAlert, error) {
	return nil, errors.New("not implemented")
}
func (f *fakeReportsRepository) QuerySystemAlerts(ctx context.Context, query AlertQuery) ([]SystemAlert, error) {
	return nil, errors.New("not implemented")
}
func (f *fakeReportsRepository) UpdateSystemAlert(ctx context.Context, alert *SystemAlert) error {
	return errors.New("not implemented")
}
func (f *fakeReportsRepository) GetLatestSnapshot(ctx context.Context, snapshotType string) (*SystemStatusSnapshot, error) {
	return nil, errors.New("not implemented")
}

func (f *fakeReportsRepository) ListSnapshots(ctx context.Context, snapshotType string, limit int) ([]SystemStatusSnapshot, error) {
	var matches []SystemStatusSnapshot
	for _, s := range f.snapshots {
		if s.SnapshotType == snapshotType {
			matches = append(matches, s)
		}
	}
	if limit > 0 && len(matches) > limit {
		matches = matches[:limit]
	}
	return matches, nil
}

func (f *fakeReportsRepository) GetSnapshotByID(ctx context.Context, id string) (*SystemStatusSnapshot, error) {
	for _, s := range f.snapshots {
		if s.ID == id {
			return &s, nil
		}
	}
	return nil, gorm.ErrRecordNotFound
}

func (f *fakeReportsRepository) ListServiceDependencies(ctx context.Context) ([]ServiceDependency, error) {
	return nil, errors.New("not implemented")
}
func (f *fakeReportsRepository) CalculateUptimePercentage(ctx context.Context, serviceName string, startTime time.Time) (float64, error) {
	return 0, errors.New("not implemented")
}

func TestListDailyReports_ReturnsMetadataForDailySnapshots(t *testing.T) {
	repo := &fakeReportsRepository{
		snapshots: []SystemStatusSnapshot{
			{
				ID:              "report-1",
				SnapshotType:    "daily",
				SnapshotTime:    time.Date(2026, 1, 15, 0, 0, 0, 0, time.UTC),
				OverallStatus:   "healthy",
				ServiceStatus:   datatypes.JSON([]byte("{}")),
				MetricSummaries: datatypes.JSON([]byte("{}")),
			},
			{
				ID:              "report-hourly",
				SnapshotType:    "hourly",
				SnapshotTime:    time.Date(2026, 1, 15, 1, 0, 0, 0, time.UTC),
				OverallStatus:   "healthy",
				ServiceStatus:   datatypes.JSON([]byte("{}")),
				MetricSummaries: datatypes.JSON([]byte("{}")),
			},
		},
	}
	svc := NewService(repo)

	reports, err := svc.ListDailyReports(context.Background())
	require.NoError(t, err)
	require.Len(t, reports, 1)
	assert.Equal(t, "report-1", reports[0].ID)
	assert.Equal(t, "healthy", reports[0].Status)
	assert.True(t, reports[0].SizeBytes > 0)
	assert.Equal(t, time.Date(2026, 1, 15, 0, 0, 0, 0, time.UTC), reports[0].Date)
}

func TestGetDailyReportContent_ReturnsFilenameAndContent(t *testing.T) {
	repo := &fakeReportsRepository{
		snapshots: []SystemStatusSnapshot{
			{
				ID:              "report-1",
				SnapshotType:    "daily",
				SnapshotTime:    time.Date(2026, 1, 15, 0, 0, 0, 0, time.UTC),
				OverallStatus:   "healthy",
				ServiceStatus:   datatypes.JSON([]byte("{}")),
				MetricSummaries: datatypes.JSON([]byte("{}")),
			},
		},
	}
	svc := NewService(repo)

	filename, content, err := svc.GetDailyReportContent(context.Background(), "report-1")
	require.NoError(t, err)
	assert.Equal(t, "daily-report-2026-01-15.json", filename)
	assert.True(t, len(content) > 0)
	assert.Contains(t, string(content), "healthy")
}

func TestGetDailyReportContent_NotFound(t *testing.T) {
	repo := &fakeReportsRepository{}
	svc := NewService(repo)

	_, _, err := svc.GetDailyReportContent(context.Background(), "missing")
	assert.ErrorIs(t, err, gorm.ErrRecordNotFound)
}
