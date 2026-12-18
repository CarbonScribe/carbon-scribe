package minting

import (
	"crypto/sha256"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestCanonicalizeBoundaryIsDeterministic(t *testing.T) {
	raw := []byte(`{"type":"Polygon","coordinates":[[[0,0],[1,0],[1,1],[0,1],[0,0]]]}`)

	firstBytes, firstHash, err := CanonicalizeBoundary(raw)
	require.NoError(t, err)
	secondBytes, secondHash, err := CanonicalizeBoundary(raw)
	require.NoError(t, err)

	require.Equal(t, firstBytes, secondBytes)
	require.Equal(t, firstHash, secondHash)
	require.Equal(t, sha256.Sum256(firstBytes), firstHash)
	require.Equal(t, `{"type":"Polygon","coordinates":[[[0,0],[1,0],[1,1],[0,1],[0,0]]]}`, string(firstBytes))
}

func TestCanonicalizeBoundaryNormalizesCoordinateOrder(t *testing.T) {
	counterClockwise := []byte(`{"type":"Polygon","coordinates":[[[0,0],[1,0],[1,1],[0,1],[0,0]]]}`)
	clockwiseRotated := []byte(`{"type":"Polygon","coordinates":[[[1,1],[1,0],[0,0],[0,1],[1,1]]]}`)

	firstBytes, firstHash, err := CanonicalizeBoundary(counterClockwise)
	require.NoError(t, err)
	secondBytes, secondHash, err := CanonicalizeBoundary(clockwiseRotated)
	require.NoError(t, err)

	require.Equal(t, firstBytes, secondBytes)
	require.Equal(t, firstHash, secondHash)
}
