FROM golang:1.24-alpine AS build

WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 go build -o /out/project-portal-api ./cmd/api

FROM alpine:3.21

RUN apk add --no-cache ca-certificates
WORKDIR /app
COPY --from=build /out/project-portal-api ./project-portal-api

EXPOSE 8080
CMD ["./project-portal-api"]