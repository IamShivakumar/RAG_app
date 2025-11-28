from django.urls import path
from . import views

urlpatterns = [
    path('', views.home, name='home'),
    path('login/', views.login_view, name='login'),
    path('logout/', views.logout_view, name='logout'),
    path('health/', views.HealthCheckView.as_view(), name='health'),
    # API endpoints
    path('api/documents/', views.DocumentListCreateView.as_view(), name='document-list-create'),
    path('api/sessions/', views.ChatSessionListCreateView.as_view(), name='session-list-create'),
    path('api/sessions/<int:session_id>/messages/', views.SessionMessagesListView.as_view(), name='session-messages'),
    path('api/chat/', views.ChatAPIView.as_view(), name='chat'),
]
