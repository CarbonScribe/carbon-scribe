package main

import (
	"context"

	"carbon-scribe/project-portal/project-portal-backend/internal/collaboration"
)

// collaborationSellerAuthorizer adapts the collaboration module's project
// membership store to financing.SellerAuthorizer: a forward sale's seller
// must hold an owner or manager role on the agreement's project (#897).
type collaborationSellerAuthorizer struct {
	repo collaboration.Repository
}

func (a collaborationSellerAuthorizer) IsAuthorizedSeller(ctx context.Context, projectID, userID string) (bool, error) {
	member, err := a.repo.GetMember(ctx, projectID, userID)
	if err != nil {
		return false, nil
	}
	return member.Role == "owner" || member.Role == "manager", nil
}
