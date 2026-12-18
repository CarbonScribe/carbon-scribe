package collaboration

import (
	"carbon-scribe/project-portal/project-portal-backend/internal/auth"

	"github.com/gin-gonic/gin"
)

func RegisterRoutes(v1 *gin.RouterGroup, h *Handler, tokenManager *auth.TokenManager) {
	collab := v1.Group("/collaboration")
	collab.Use(auth.AuthMiddleware(tokenManager))
	{
		repo := h.service.repo
		anyMember := RequireProjectMember(repo, "")
		managerOrAbove := RequireProjectMember(repo, "manager")

		// Project members
		collab.GET("/projects/:id/members", anyMember, h.ListMembers)
		collab.GET("/projects/:id/members/:userId", anyMember, h.GetEnrichedMember)
		collab.DELETE("/projects/:id/members/:userId", managerOrAbove, h.RemoveMember)

		// Project invitations
		collab.POST("/projects/:id/invite", managerOrAbove, h.InviteUser)
		collab.GET("/projects/:id/invitations", anyMember, h.ListInvitations)
		// Resend/cancel are keyed by invitationId, not a project ID, and
		// already check the actor's role against the invitation's own
		// project in Service.checkUserPermission. Accept/decline are called
		// by the invitee before they are a member at all, so neither can go
		// through RequireProjectMember.
		collab.POST("/invitations/:invitationId/resend", h.ResendInvitation)
		collab.POST("/invitations/:invitationId/cancel", h.CancelInvitation)
		collab.POST("/invitations/:invitationId/accept", h.AcceptInvitation)
		collab.POST("/invitations/:invitationId/decline", h.DeclineInvitation)

		// Activity feed
		collab.GET("/projects/:id/activities", anyMember, h.GetActivities)

		// Comments
		collab.GET("/projects/:id/comments", anyMember, h.ListComments)
		collab.POST("/comments", anyMember, h.CreateComment)

		// Tasks
		collab.GET("/projects/:id/tasks", anyMember, h.ListTasks)
		collab.POST("/tasks", anyMember, h.CreateTask)
		// UpdateTask resolves its project from the existing task (the id
		// param here is the task, not the project), so its membership check
		// lives in the handler instead of this generic middleware.
		collab.PATCH("/tasks/:id", h.UpdateTask)

		// Resources
		collab.GET("/projects/:id/resources", anyMember, h.ListResources)
		collab.POST("/resources", anyMember, h.CreateResource)
	}
}
