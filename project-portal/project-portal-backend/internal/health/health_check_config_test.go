package health

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

// fakeConfigRepository is a minimal in-memory Repository used to test the
// health check configuration behavior introduced for #901, without needing
// a real database.
type fakeConfigRepository struct {
	checksByName map[string]*ServiceHealthCheck
	nextID       int
}

func newFakeConfigRepository() *fakeConfigRepository {
	return &fakeConfigRepository{checksByName: map[string]*ServiceHealthCheck{}}
}

func (f *fakeConfigRepository) CreateSystemMetric(ctx context.Context, metric *SystemMetric) error {
	return errors.New("not implemented")
}
func (f *fakeConfigRepository) QuerySystemMetrics(ctx context.Context, query MetricQuery) ([]SystemMetric, error) {
	return nil, errors.New("not implemented")
}
func (f *fakeConfigRepository) PingDB(ctx context.Context) error { return nil }
func (f *fakeConfigRepository) ListServiceHealthChecks(ctx context.Context) ([]ServiceHealthCheck, error) {
	return nil, errors.New("not implemented")
}

func (f *fakeConfigRepository) CreateServiceHealthCheck(ctx context.Context, check *ServiceHealthCheck) error {
	f.nextID++
	check.ID = "fake-id"
	check.CreatedAt = time.Now()
	check.UpdatedAt = time.Now()
	f.checksByName[check.ServiceName] = check
	return nil
}

func (f *fakeConfigRepository) GetServiceHealthCheckByName(ctx context.Context, serviceName string) (*ServiceHealthCheck, error) {
	check, ok := f.checksByName[serviceName]
	if !ok {
		return nil, gorm.ErrRecordNotFound
	}
	return check, nil
}

func (f *fakeConfigRepository) UpdateServiceHealthCheck(ctx context.Context, check *ServiceHealthCheck) error {
	if _, ok := f.checksByName[check.ServiceName]; !ok {
		return gorm.ErrRecordNotFound
	}
	f.checksByName[check.ServiceName] = check
	return nil
}

func (f *fakeConfigRepository) GetSystemAlertByID(ctx context.Context, id string) (*SystemAlert, error) {
	return nil, errors.New("not implemented")
}
func (f *fakeConfigRepository) QuerySystemAlerts(ctx context.Context, query AlertQuery) ([]SystemAlert, error) {
	return nil, errors.New("not implemented")
}
func (f *fakeConfigRepository) UpdateSystemAlert(ctx context.Context, alert *SystemAlert) error {
	return errors.New("not implemented")
}
func (f *fakeConfigRepository) GetLatestSnapshot(ctx context.Context, snapshotType string) (*SystemStatusSnapshot, error) {
	return nil, errors.New("not implemented")
}
func (f *fakeConfigRepository) ListSnapshots(ctx context.Context, snapshotType string, limit int) ([]SystemStatusSnapshot, error) {
	return nil, errors.New("not implemented")
}
func (f *fakeConfigRepository) GetSnapshotByID(ctx context.Context, id string) (*SystemStatusSnapshot, error) {
	return nil, errors.New("not implemented")
}
func (f *fakeConfigRepository) ListServiceDependencies(ctx context.Context) ([]ServiceDependency, error) {
	return nil, errors.New("not implemented")
}
func (f *fakeConfigRepository) CalculateUptimePercentage(ctx context.Context, serviceName string, startTime time.Time) (float64, error) {
	return 0, errors.New("not implemented")
}

func TestGetHealthCheckConfig_CreatesDefaultsOnFirstAccess(t *testing.T) {
	repo := newFakeConfigRepository()
	svc := NewService(repo)

	config, err := svc.GetHealthCheckConfig(context.Background(), "my-service")
	require.NoError(t, err)
	assert.Equal(t, "my-service", config.ServiceName)
	assert.Equal(t, 60, config.IntervalSeconds)
	assert.Equal(t, 5, config.TimeoutSeconds)
	assert.Equal(t, 3, config.Retries)
}

func TestGetHealthCheckConfig_ReturnsSavedConfigOnSubsequentAccess(t *testing.T) {
	repo := newFakeConfigRepository()
	svc := NewService(repo)
	ctx := context.Background()

	_, err := svc.GetHealthCheckConfig(ctx, "my-service")
	require.NoError(t, err)

	_, err = svc.UpdateHealthCheckConfig(ctx, "my-service", UpdateHealthCheckConfigRequest{
		IntervalSeconds: 120,
		TimeoutSeconds:  20,
		Retries:         5,
	})
	require.NoError(t, err)

	config, err := svc.GetHealthCheckConfig(ctx, "my-service")
	require.NoError(t, err)
	assert.Equal(t, 120, config.IntervalSeconds)
	assert.Equal(t, 20, config.TimeoutSeconds)
	assert.Equal(t, 5, config.Retries)
}

func TestUpdateHealthCheckConfig_RejectsIntervalBelowMinimum(t *testing.T) {
	repo := newFakeConfigRepository()
	svc := NewService(repo)

	_, err := svc.UpdateHealthCheckConfig(context.Background(), "my-service", UpdateHealthCheckConfigRequest{
		IntervalSeconds: 5,
		TimeoutSeconds:  2,
		Retries:         3,
	})
	assert.ErrorIs(t, err, ErrInvalidHealthCheckConfig)
}

func TestUpdateHealthCheckConfig_RejectsTimeoutNotLessThanInterval(t *testing.T) {
	repo := newFakeConfigRepository()
	svc := NewService(repo)

	_, err := svc.UpdateHealthCheckConfig(context.Background(), "my-service", UpdateHealthCheckConfigRequest{
		IntervalSeconds: 30,
		TimeoutSeconds:  30,
		Retries:         3,
	})
	assert.ErrorIs(t, err, ErrInvalidHealthCheckConfig)
}

func TestUpdateHealthCheckConfig_RejectsRetriesOutOfRange(t *testing.T) {
	repo := newFakeConfigRepository()
	svc := NewService(repo)

	_, err := svc.UpdateHealthCheckConfig(context.Background(), "my-service", UpdateHealthCheckConfigRequest{
		IntervalSeconds: 60,
		TimeoutSeconds:  5,
		Retries:         11,
	})
	assert.ErrorIs(t, err, ErrInvalidHealthCheckConfig)
}

func TestUpdateHealthCheckConfig_PersistsValidConfig(t *testing.T) {
	repo := newFakeConfigRepository()
	svc := NewService(repo)

	config, err := svc.UpdateHealthCheckConfig(context.Background(), "my-service", UpdateHealthCheckConfigRequest{
		IntervalSeconds: 90,
		TimeoutSeconds:  15,
		Retries:         7,
	})
	require.NoError(t, err)
	assert.Equal(t, 90, config.IntervalSeconds)
	assert.Equal(t, 15, config.TimeoutSeconds)
	assert.Equal(t, 7, config.Retries)
}
