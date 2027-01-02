package main

import (
	"flag"
	"fmt"
	"os"

	"k8s.io/apimachinery/pkg/runtime"
	clientgoscheme "k8s.io/client-go/kubernetes/scheme"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/cache"
	"sigs.k8s.io/controller-runtime/pkg/healthz"
	"sigs.k8s.io/controller-runtime/pkg/log/zap"
	metricsserver "sigs.k8s.io/controller-runtime/pkg/metrics/server"

	agentboxv1alpha1 "github.com/novibe-org/agentbox/api/v1alpha1"
	"github.com/novibe-org/agentbox/internal/controller"
)

func main() {
	namespace := flag.String("namespace", "default", "Namespace of the host's issues and sessions.")
	probeAddress := flag.String("health-probe-bind-address", ":8081", "Address the health probes are served on.")
	gitHubAPI := flag.String("github-api", "https://api.github.com", "Address of GitHub's REST API.")
	hostOwner := flag.String("host-owner", "", "GitHub login of the host's owner, who answers the questions.")
	flag.Parse()
	ctrl.SetLogger(zap.New())
	if err := run(*namespace, *probeAddress, *gitHubAPI, *hostOwner); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run(namespace, probeAddress, gitHubAPI, hostOwner string) error {
	scheme := runtime.NewScheme()
	if err := clientgoscheme.AddToScheme(scheme); err != nil {
		return err
	}
	if err := agentboxv1alpha1.AddToScheme(scheme); err != nil {
		return err
	}
	config, err := ctrl.GetConfig()
	if err != nil {
		return err
	}
	manager, err := ctrl.NewManager(config, ctrl.Options{
		Scheme:                 scheme,
		Cache:                  cache.Options{DefaultNamespaces: map[string]cache.Config{namespace: {}}},
		Metrics:                metricsserver.Options{BindAddress: "0"},
		HealthProbeBindAddress: probeAddress,
	})
	if err != nil {
		return err
	}
	issueReconciler := &controller.IssueReconciler{Client: manager.GetClient(), APIReader: manager.GetAPIReader()}
	if err := issueReconciler.SetupWithManager(manager); err != nil {
		return err
	}
	questionReconciler := &controller.QuestionReconciler{
		Client: manager.GetClient(), APIReader: manager.GetAPIReader(), GitHubAPI: gitHubAPI, HostOwner: hostOwner,
	}
	if err := questionReconciler.SetupWithManager(manager); err != nil {
		return err
	}
	if err := manager.AddHealthzCheck("healthz", healthz.Ping); err != nil {
		return err
	}
	if err := manager.AddReadyzCheck("readyz", healthz.Ping); err != nil {
		return err
	}
	return manager.Start(ctrl.SetupSignalHandler())
}
