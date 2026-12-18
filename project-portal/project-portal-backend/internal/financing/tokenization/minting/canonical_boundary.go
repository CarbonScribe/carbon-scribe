package minting

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"math"
	"sort"
)

type boundaryGeometry struct {
	Type        string          `json:"type"`
	Coordinates json.RawMessage `json:"coordinates"`
}

// CanonicalizeBoundary serializes a Polygon or MultiPolygon as compact GeoJSON
// and hashes those bytes with SHA-256. Coordinates are rounded to seven decimal
// places; outer rings are counter-clockwise, holes clockwise, rings start at
// their lexicographically smallest rotation, and holes/polygon components are
// sorted lexicographically. The resulting object contains only type and
// coordinates, in that order, with no insignificant whitespace.
func CanonicalizeBoundary(raw []byte) ([]byte, [32]byte, error) {
	var geometry boundaryGeometry
	if err := json.Unmarshal(raw, &geometry); err != nil {
		return nil, [32]byte{}, fmt.Errorf("decode GeoJSON geometry: %w", err)
	}

	var coordinates any
	switch geometry.Type {
	case "Polygon":
		var polygon [][][]float64
		if err := json.Unmarshal(geometry.Coordinates, &polygon); err != nil {
			return nil, [32]byte{}, fmt.Errorf("decode Polygon coordinates: %w", err)
		}
		normalized, err := canonicalPolygon(polygon)
		if err != nil {
			return nil, [32]byte{}, err
		}
		coordinates = normalized
	case "MultiPolygon":
		var polygons [][][][]float64
		if err := json.Unmarshal(geometry.Coordinates, &polygons); err != nil {
			return nil, [32]byte{}, fmt.Errorf("decode MultiPolygon coordinates: %w", err)
		}
		if len(polygons) == 0 {
			return nil, [32]byte{}, fmt.Errorf("multipolygon has no polygons")
		}
		normalized := make([][][][]float64, 0, len(polygons))
		for _, polygon := range polygons {
			canonical, err := canonicalPolygon(polygon)
			if err != nil {
				return nil, [32]byte{}, err
			}
			normalized = append(normalized, canonical)
		}
		sort.Slice(normalized, func(i, j int) bool {
			left, _ := json.Marshal(normalized[i])
			right, _ := json.Marshal(normalized[j])
			return bytes.Compare(left, right) < 0
		})
		coordinates = normalized
	default:
		return nil, [32]byte{}, fmt.Errorf("boundary geometry type must be Polygon or MultiPolygon, got %q", geometry.Type)
	}

	canonical, err := json.Marshal(struct {
		Type        string `json:"type"`
		Coordinates any    `json:"coordinates"`
	}{Type: geometry.Type, Coordinates: coordinates})
	if err != nil {
		return nil, [32]byte{}, fmt.Errorf("encode canonical GeoJSON: %w", err)
	}
	return canonical, sha256.Sum256(canonical), nil
}

func canonicalPolygon(polygon [][][]float64) ([][][]float64, error) {
	if len(polygon) == 0 {
		return nil, fmt.Errorf("polygon has no rings")
	}
	rings := make([][][]float64, len(polygon))
	for i, ring := range polygon {
		canonical, err := canonicalRing(ring, i == 0)
		if err != nil {
			return nil, fmt.Errorf("canonicalize ring %d: %w", i, err)
		}
		rings[i] = canonical
	}
	if len(rings) > 2 {
		sort.Slice(rings[1:], func(i, j int) bool {
			left, _ := json.Marshal(rings[i+1])
			right, _ := json.Marshal(rings[j+1])
			return bytes.Compare(left, right) < 0
		})
	}
	return rings, nil
}

func canonicalRing(ring [][]float64, counterClockwise bool) ([][]float64, error) {
	if len(ring) < 4 {
		return nil, fmt.Errorf("ring must contain at least four coordinates")
	}
	dimension := len(ring[0])
	if dimension < 2 {
		return nil, fmt.Errorf("coordinates must contain longitude and latitude")
	}
	points := make([][]float64, len(ring))
	for i, point := range ring {
		if len(point) != dimension {
			return nil, fmt.Errorf("coordinate %d has a different number of ordinates", i)
		}
		points[i] = make([]float64, len(point))
		for j, ordinate := range point {
			if math.IsNaN(ordinate) || math.IsInf(ordinate, 0) {
				return nil, fmt.Errorf("coordinate %d contains a non-finite value", i)
			}
			rounded := math.Round(ordinate*1e7) / 1e7
			if rounded == 0 {
				rounded = 0
			}
			points[i][j] = rounded
		}
		if points[i][0] < -180 || points[i][0] > 180 || points[i][1] < -90 || points[i][1] > 90 {
			return nil, fmt.Errorf("coordinate %d is outside longitude/latitude bounds", i)
		}
	}

	last := len(points) - 1
	if !equalCoordinate(points[0], points[last]) {
		return nil, fmt.Errorf("ring must be closed")
	}
	points = points[:last]
	if len(points) < 3 {
		return nil, fmt.Errorf("ring must contain at least three distinct vertices")
	}

	area := signedArea(points)
	if area == 0 {
		return nil, fmt.Errorf("ring has zero area at seven-decimal precision")
	}
	if (area > 0) != counterClockwise {
		reverseCoordinates(points)
	}
	rotateToCanonicalStart(points)

	closed := make([][]float64, 0, len(points)+1)
	closed = append(closed, points...)
	closed = append(closed, append([]float64(nil), points[0]...))
	return closed, nil
}

func signedArea(points [][]float64) float64 {
	area := 0.0
	for i, point := range points {
		next := points[(i+1)%len(points)]
		area += point[0]*next[1] - next[0]*point[1]
	}
	return area / 2
}

func equalCoordinate(left, right []float64) bool {
	if len(left) != len(right) {
		return false
	}
	for i := range left {
		if left[i] != right[i] {
			return false
		}
	}
	return true
}

func reverseCoordinates(points [][]float64) {
	for left, right := 0, len(points)-1; left < right; left, right = left+1, right-1 {
		points[left], points[right] = points[right], points[left]
	}
}

func rotateToCanonicalStart(points [][]float64) {
	start := 0
	for candidate := 1; candidate < len(points); candidate++ {
		if compareRotations(points, candidate, start) < 0 {
			start = candidate
		}
	}
	if start == 0 {
		return
	}
	rotated := append(append([][]float64(nil), points[start:]...), points[:start]...)
	copy(points, rotated)
}

func compareRotations(points [][]float64, left, right int) int {
	for offset := 0; offset < len(points); offset++ {
		a := points[(left+offset)%len(points)]
		b := points[(right+offset)%len(points)]
		for i := range a {
			if a[i] < b[i] {
				return -1
			}
			if a[i] > b[i] {
				return 1
			}
		}
		if len(a) < len(b) {
			return -1
		}
		if len(a) > len(b) {
			return 1
		}
	}
	return 0
}
