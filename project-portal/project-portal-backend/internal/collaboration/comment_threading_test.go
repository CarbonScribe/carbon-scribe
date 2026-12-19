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

func postComment(t *testing.T, router http.Handler, token string, body map[string]any) *httptest.ResponseRecorder {
	t.Helper()
	payload, err := json.Marshal(body)
	require.NoError(t, err)

	req := httptest.NewRequest(http.MethodPost, "/api/v1/collaboration/comments", bytes.NewBuffer(payload))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+token)
	resp := httptest.NewRecorder()
	router.ServeHTTP(resp, req)
	return resp
}

func TestAddComment_ValidReplyInheritsDepth(t *testing.T) {
	tokenManager := auth.NewTokenManager("test-secret", 15*time.Minute, 24*time.Hour)
	repo := &FakeCollaborationRepo{
		Comments: []Comment{{ID: "root-1", ProjectID: "p1", Content: "root", Depth: 0}},
	}
	router := newCollaborationTestRouter(repo, tokenManager)
	token := bearerTokenForUser(t, tokenManager, "contributor-user")

	resp := postComment(t, router, token, map[string]any{
		"project_id": "p1",
		"parent_id":  "root-1",
		"content":    "a reply",
	})

	require.Equal(t, http.StatusCreated, resp.Code, "body=%s", resp.Body.String())
	require.NotNil(t, repo.CreatedComment)
	assert.Equal(t, 1, repo.CreatedComment.Depth)
	assert.Equal(t, "root-1", *repo.CreatedComment.ParentID)
}

func TestAddComment_MissingParentRejected(t *testing.T) {
	tokenManager := auth.NewTokenManager("test-secret", 15*time.Minute, 24*time.Hour)
	repo := &FakeCollaborationRepo{}
	router := newCollaborationTestRouter(repo, tokenManager)
	token := bearerTokenForUser(t, tokenManager, "contributor-user")

	resp := postComment(t, router, token, map[string]any{
		"project_id": "p1",
		"parent_id":  "does-not-exist",
		"content":    "orphan reply",
	})

	assert.Equal(t, http.StatusBadRequest, resp.Code, "body=%s", resp.Body.String())
	assert.Nil(t, repo.CreatedComment)
}

func TestAddComment_CrossProjectParentRejected(t *testing.T) {
	tokenManager := auth.NewTokenManager("test-secret", 15*time.Minute, 24*time.Hour)
	repo := &FakeCollaborationRepo{
		Comments: []Comment{{ID: "root-other-project", ProjectID: "p2", Content: "root", Depth: 0}},
	}
	router := newCollaborationTestRouter(repo, tokenManager)
	token := bearerTokenForUser(t, tokenManager, "contributor-user")

	resp := postComment(t, router, token, map[string]any{
		"project_id": "p1",
		"parent_id":  "root-other-project",
		"content":    "cross-project reply",
	})

	assert.Equal(t, http.StatusBadRequest, resp.Code, "body=%s", resp.Body.String())
	assert.Nil(t, repo.CreatedComment)
}

func TestAddComment_DepthCapRejectsDeepReply(t *testing.T) {
	tokenManager := auth.NewTokenManager("test-secret", 15*time.Minute, 24*time.Hour)
	repo := &FakeCollaborationRepo{
		Comments: []Comment{{ID: "deepest", ProjectID: "p1", Content: "at the cap", Depth: DefaultMaxCommentDepth}},
	}
	router := newCollaborationTestRouter(repo, tokenManager)
	token := bearerTokenForUser(t, tokenManager, "contributor-user")

	resp := postComment(t, router, token, map[string]any{
		"project_id": "p1",
		"parent_id":  "deepest",
		"content":    "one reply too many",
	})

	assert.Equal(t, http.StatusBadRequest, resp.Code, "body=%s", resp.Body.String())
	assert.Nil(t, repo.CreatedComment)
}

func TestAddComment_RootCommentHasZeroDepth(t *testing.T) {
	tokenManager := auth.NewTokenManager("test-secret", 15*time.Minute, 24*time.Hour)
	repo := &FakeCollaborationRepo{}
	router := newCollaborationTestRouter(repo, tokenManager)
	token := bearerTokenForUser(t, tokenManager, "contributor-user")

	resp := postComment(t, router, token, map[string]any{
		"project_id": "p1",
		"content":    "a root comment",
	})

	require.Equal(t, http.StatusCreated, resp.Code, "body=%s", resp.Body.String())
	require.NotNil(t, repo.CreatedComment)
	assert.Equal(t, 0, repo.CreatedComment.Depth)
}
