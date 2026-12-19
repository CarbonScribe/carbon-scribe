package collaboration

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"carbon-scribe/project-portal/project-portal-backend/internal/auth"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestRoleAtLeast(t *testing.T) {
	assert.True(t, roleAtLeast("owner", "manager"))
	assert.True(t, roleAtLeast("manager", "manager"))
	assert.False(t, roleAtLeast("contributor", "manager"))
	assert.False(t, roleAtLeast("viewer", "manager"))
	assert.True(t, roleAtLeast("viewer", ""))
	assert.False(t, roleAtLeast("unknown-role", "manager"))
}

func TestCollaborationMembership_NonMemberGetsForbiddenOnReadAndWriteRoutes(t *testing.T) {
	tokenManager := auth.NewTokenManager("test-secret", 15*time.Minute, 24*time.Hour)
	repo := &FakeCollaborationRepo{NonMembers: map[string]bool{"outsider-1": true}}
	router := newCollaborationTestRouter(repo, tokenManager)
	token := bearerTokenForUser(t, tokenManager, "outsider-1")

	tests := []struct {
		name   string
		method string
		path   string
		body   map[string]any
	}{
		{name: "list comments", method: http.MethodGet, path: "/api/v1/collaboration/projects/p1/comments"},
		{name: "list tasks", method: http.MethodGet, path: "/api/v1/collaboration/projects/p1/tasks"},
		{name: "list resources", method: http.MethodGet, path: "/api/v1/collaboration/projects/p1/resources"},
		{name: "list members", method: http.MethodGet, path: "/api/v1/collaboration/projects/p1/members"},
		{name: "list activities", method: http.MethodGet, path: "/api/v1/collaboration/projects/p1/activities"},
		{name: "create comment", method: http.MethodPost, path: "/api/v1/collaboration/comments", body: map[string]any{"project_id": "p1", "content": "hi"}},
		{name: "create task", method: http.MethodPost, path: "/api/v1/collaboration/tasks", body: map[string]any{"project_id": "p1", "title": "Task"}},
		{name: "create resource", method: http.MethodPost, path: "/api/v1/collaboration/resources", body: map[string]any{"project_id": "p1", "type": "document", "name": "Spec"}},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var bodyBytes []byte
			if tt.body != nil {
				var err error
				bodyBytes, err = json.Marshal(tt.body)
				require.NoError(t, err)
			}
			req := httptest.NewRequest(tt.method, tt.path, bytes.NewBuffer(bodyBytes))
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("Authorization", "Bearer "+token)
			resp := httptest.NewRecorder()

			router.ServeHTTP(resp, req)
			assert.Equal(t, http.StatusForbidden, resp.Code, "body=%s", resp.Body.String())
		})
	}
}

func TestCollaborationMembership_MemberCanReadAndWrite(t *testing.T) {
	tokenManager := auth.NewTokenManager("test-secret", 15*time.Minute, 24*time.Hour)
	repo := &FakeCollaborationRepo{}
	router := newCollaborationTestRouter(repo, tokenManager)
	token := bearerTokenForUser(t, tokenManager, "contributor-user")

	req := httptest.NewRequest(http.MethodGet, "/api/v1/collaboration/projects/p1/comments", nil)
	req.Header.Set("Authorization", "Bearer "+token)
	resp := httptest.NewRecorder()
	router.ServeHTTP(resp, req)
	assert.Equal(t, http.StatusOK, resp.Code, "body=%s", resp.Body.String())

	body, err := json.Marshal(map[string]any{"project_id": "p1", "content": "hello"})
	require.NoError(t, err)
	req = httptest.NewRequest(http.MethodPost, "/api/v1/collaboration/comments", bytes.NewBuffer(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+token)
	resp = httptest.NewRecorder()
	router.ServeHTTP(resp, req)
	assert.Equal(t, http.StatusCreated, resp.Code, "body=%s", resp.Body.String())
}

func TestCollaborationMembership_MissingProjectReturnsNotFound(t *testing.T) {
	tokenManager := auth.NewTokenManager("test-secret", 15*time.Minute, 24*time.Hour)
	repo := &FakeCollaborationRepo{ProjectNotFound: true}
	router := newCollaborationTestRouter(repo, tokenManager)
	token := bearerTokenForUser(t, tokenManager, "owner-user")

	req := httptest.NewRequest(http.MethodGet, "/api/v1/collaboration/projects/missing-project/comments", nil)
	req.Header.Set("Authorization", "Bearer "+token)
	resp := httptest.NewRecorder()
	router.ServeHTTP(resp, req)

	assert.Equal(t, http.StatusNotFound, resp.Code, "body=%s", resp.Body.String())
}

func TestCollaborationMembership_RequireManagerBlocksLowerRoles(t *testing.T) {
	tokenManager := auth.NewTokenManager("test-secret", 15*time.Minute, 24*time.Hour)
	repo := &FakeCollaborationRepo{}
	router := newCollaborationTestRouter(repo, tokenManager)
	token := bearerTokenForUser(t, tokenManager, "contributor-user")

	body, err := json.Marshal(map[string]any{"email": "invitee@example.com", "role": "Contributor"})
	require.NoError(t, err)
	req := httptest.NewRequest(http.MethodPost, "/api/v1/collaboration/projects/p1/invite", bytes.NewBuffer(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+token)
	resp := httptest.NewRecorder()
	router.ServeHTTP(resp, req)

	assert.Equal(t, http.StatusForbidden, resp.Code, "body=%s", resp.Body.String())
}

func TestCreateTaskRejectsNonMemberAssignee(t *testing.T) {
	tokenManager := auth.NewTokenManager("test-secret", 15*time.Minute, 24*time.Hour)
	repo := &FakeCollaborationRepo{NonMembers: map[string]bool{"outsider-assignee": true}}
	router := newCollaborationTestRouter(repo, tokenManager)
	token := bearerTokenForUser(t, tokenManager, "owner-user")

	body, err := json.Marshal(map[string]any{
		"project_id":  "p1",
		"title":       "Task",
		"assigned_to": "outsider-assignee",
	})
	require.NoError(t, err)
	req := httptest.NewRequest(http.MethodPost, "/api/v1/collaboration/tasks", bytes.NewBuffer(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+token)
	resp := httptest.NewRecorder()
	router.ServeHTTP(resp, req)

	assert.Equal(t, http.StatusInternalServerError, resp.Code, "body=%s", resp.Body.String())
	assert.Nil(t, repo.CreatedTask)
}

func TestUpdateTaskEnforcesActorMembership(t *testing.T) {
	tokenManager := auth.NewTokenManager("test-secret", 15*time.Minute, 24*time.Hour)
	repo := &FakeCollaborationRepo{
		Tasks:      []Task{{ID: "task-1", ProjectID: "p1", Title: "Existing", Status: "todo"}},
		NonMembers: map[string]bool{"outsider-1": true},
	}
	router := newCollaborationTestRouter(repo, tokenManager)
	token := bearerTokenForUser(t, tokenManager, "outsider-1")

	body, err := json.Marshal(map[string]any{"status": "done"})
	require.NoError(t, err)
	req := httptest.NewRequest(http.MethodPatch, "/api/v1/collaboration/tasks/task-1", bytes.NewBuffer(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+token)
	resp := httptest.NewRecorder()
	router.ServeHTTP(resp, req)

	assert.Equal(t, http.StatusForbidden, resp.Code, "body=%s", resp.Body.String())
}
