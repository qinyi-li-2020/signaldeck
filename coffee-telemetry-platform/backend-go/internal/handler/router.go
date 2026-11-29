package handler

import (
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/go-chi/cors"
)

func NewRouter(brewHandler *BrewHandler) http.Handler {
	r := chi.NewRouter()

	r.Use(middleware.RequestID)
	r.Use(middleware.RealIP)
	r.Use(middleware.Logger)
	r.Use(middleware.Recoverer)
	r.Use(cors.Handler(cors.Options{
		AllowedOrigins:   []string{"*"},
		AllowedMethods:   []string{"GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"},
		AllowedHeaders:   []string{"Accept", "Authorization", "Content-Type", "Range"},
		ExposedHeaders:   []string{"Content-Range", "Accept-Ranges", "Content-Length"},
		AllowCredentials: false,
		MaxAge:           300,
	}))

	r.Route("/api/v1", func(r chi.Router) {
		r.Use(brewHandler.OptionalAuth)

		r.Get("/health", brewHandler.Health)

		// Authentication endpoints
		r.Route("/auth", func(r chi.Router) {
			r.Get("/me", brewHandler.AuthMe)
			r.Post("/login", brewHandler.Login)
			r.Post("/logout", brewHandler.Logout)
			r.With(brewHandler.RequireAuth).Post("/change-password", brewHandler.ChangePassword)
		})

		// User management (Admin only)
		r.Route("/users", func(r chi.Router) {
			r.Use(brewHandler.RequireAdmin)
			r.Get("/", brewHandler.ListUsers)
			r.Post("/", brewHandler.CreateUser)
			r.Patch("/{id}", brewHandler.UpdateUser)
			r.Delete("/{id}", brewHandler.DeleteUser)
		})

		// Brews: Guests can read; Editors & Admins can add/edit; Admins can delete
		r.Route("/brews", func(r chi.Router) {
			r.Get("/", brewHandler.ListBrews)
			r.Get("/{id}", brewHandler.GetBrewDetail)
			r.Get("/{id}/video", brewHandler.StreamBrewVideo)

			r.With(brewHandler.RequireAuth).Post("/", brewHandler.UploadBrew)
			r.With(brewHandler.RequireAuth).Post("/backfill-kpis", brewHandler.BackfillKPIs)
			r.With(brewHandler.RequireAuth).Patch("/{id}", brewHandler.UpdateBrew)
			r.With(brewHandler.RequireAuth).Post("/{id}/reanalyze", brewHandler.ReanalyzeBrew)

			r.With(brewHandler.RequireAdmin).Delete("/{id}", brewHandler.DeleteBrew)
		})

		// Coffee Beans: Guests can read; Editors & Admins can add/edit; Admins can delete
		r.Route("/beans", func(r chi.Router) {
			r.Get("/", brewHandler.ListBeans)
			r.Get("/{id}", brewHandler.GetBean)
			r.Get("/{id}/bags", brewHandler.ListBagsByBean)

			r.With(brewHandler.RequireAuth).Post("/", brewHandler.CreateBean)
			r.With(brewHandler.RequireAuth).Patch("/{id}", brewHandler.UpdateBean)
			r.With(brewHandler.RequireAuth).Post("/{id}/bags", brewHandler.CreateBag)

			r.With(brewHandler.RequireAdmin).Delete("/{id}", brewHandler.DeleteBean)
		})

		// Coffee Bean Bags: Guests can read; Editors & Admins can edit; Admins can delete
		r.Route("/bags", func(r chi.Router) {
			r.Get("/", brewHandler.ListBags)
			r.With(brewHandler.RequireAuth).Patch("/{id}", brewHandler.UpdateBag)
			r.With(brewHandler.RequireAdmin).Delete("/{id}", brewHandler.DeleteBag)
		})
	})

	return r
}
