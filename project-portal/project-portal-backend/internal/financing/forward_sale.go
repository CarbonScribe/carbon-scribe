package financing

import (
	"context"
	"errors"
	"math"
	"regexp"
	"strings"
)

const (
	ForwardSaleStatusPending   = "pending"
	ForwardSaleStatusActive    = "active"
	ForwardSaleStatusCompleted = "completed"
	ForwardSaleStatusCancelled = "cancelled"
)

func normalizeCurrency(value string) string {
	trimmed := strings.ToUpper(strings.TrimSpace(value))
	if trimmed == "" {
		return "USD"
	}
	return trimmed
}

// ErrNotPartyToAgreement is returned by SignForwardSale when the caller is
// neither the agreement's buyer nor an authorised seller for its project.
var ErrNotPartyToAgreement = errors.New("caller is not a party to this forward sale agreement")

// ErrInvalidContractHash is returned when a non-empty contract_hash isn't a
// hex-encoded SHA-256 digest (#897).
var ErrInvalidContractHash = errors.New("contract_hash must be a 64-character hex-encoded SHA-256 digest")

var contractHashPattern = regexp.MustCompile(`^[0-9a-fA-F]{64}$`)

// validateContractHash accepts an empty hash (not yet attached) or a
// 64-character hex SHA-256 digest; anything else is rejected.
func validateContractHash(hash string) error {
	if hash == "" {
		return nil
	}
	if !contractHashPattern.MatchString(hash) {
		return ErrInvalidContractHash
	}
	return nil
}

// SellerAuthorizer reports whether userID may act as the seller for
// projectID — a project member with owner/manager-level authority.
// Implementations typically delegate to the collaboration module's project
// membership store (#897).
type SellerAuthorizer interface {
	IsAuthorizedSeller(ctx context.Context, projectID, userID string) (bool, error)
}

// completedPaymentStatuses are the PaymentTransaction.Status values treated
// as a verified, final payment for deposit purposes.
var completedPaymentStatuses = map[string]bool{
	"completed": true,
	"succeeded": true,
	"paid":      true,
}

func isCompletedPaymentStatus(status string) bool {
	return completedPaymentStatuses[strings.ToLower(strings.TrimSpace(status))]
}

// amountsMatch compares monetary amounts with a small tolerance for
// floating-point rounding.
func amountsMatch(a, b float64) bool {
	return math.Abs(a-b) < 0.01
}
