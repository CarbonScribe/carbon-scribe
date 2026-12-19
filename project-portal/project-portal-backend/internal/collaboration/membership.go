package collaboration

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"strings"

	authctx "carbon-scribe/project-portal/project-portal-backend/internal/auth"

	"github.com/gin-gonic/gin"
)

// roleRank orders collaboration roles from least to most privileged so
// RequireProjectMember can express "at least manager" rather than an exact
// match. An unrecognized role ranks with viewer (least privilege).
var roleRank = map[string]int{
	"viewer":      0,
	"contributor": 1,
	"manager":     2,
	"owner":       3,
}

func roleAtLeast(role, minRole string) bool {
	if minRole == "" {
		return true
	}
	return roleRank[strings.ToLower(role)] >= roleRank[strings.ToLower(minRole)]
}

// resolveProjectID returns the project ID a collaboration request targets,
// from the :id path param when present, otherwise from a "project_id" field
// in the JSON body. The body is restored afterward so the handler's own
// ShouldBindJSON still sees the full payload.
func resolveProjectID(c *gin.Context) string {
	if id := c.Param("id"); id != "" {
		return id
	}

	body, err := io.ReadAll(c.Request.Body)
	if err != nil {
		return ""
	}
	c.Request.Body = io.NopCloser(bytes.NewReader(body))

	var payload struct {
		ProjectID string `json:"project_id"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return ""
	}
	return payload.ProjectID
}

// RequireProjectMember resolves the project a request targets and checks
// that the authenticated caller belongs to it with at least minRole
// (owner > manager > contributor > viewer; "" accepts any member). It must
// run after auth.AuthMiddleware, which sets the caller's user_id.
func RequireProjectMember(repo Repository, minRole string) gin.HandlerFunc {
	return func(c *gin.Context) {
		projectID := resolveProjectID(c)
		if projectID == "" {
			c.AbortWithStatusJSON(http.StatusBadRequest, gin.H{"error": "project_id is required"})
			return
		}

		exists, err := repo.ProjectExists(c.Request.Context(), projectID)
		if err != nil {
			c.AbortWithStatusJSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}
		if !exists {
			c.AbortWithStatusJSON(http.StatusNotFound, gin.H{"error": "project not found"})
			return
		}

		actorUserID, err := authctx.GetUserIDFromContext(c)
		if err != nil {
			c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"error": "unauthorized"})
			return
		}

		member, err := repo.GetMember(c.Request.Context(), projectID, actorUserID)
		if err != nil {
			c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": "not a member of this project"})
			return
		}
		if !roleAtLeast(member.Role, minRole) {
			c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": "insufficient project role"})
			return
		}

		c.Set("collaboration_project_id", projectID)
		c.Set("collaboration_member_role", member.Role)
		c.Next()
	}
}
