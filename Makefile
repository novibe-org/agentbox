# The controller's tasks, by the names Kubebuilder gives them.
CONTROLLER_GEN = go run sigs.k8s.io/controller-tools/cmd/controller-gen@v0.23.0
SETUP_ENVTEST = go run sigs.k8s.io/controller-runtime/tools/setup-envtest@v0.25.4-0.20261123171039-055e78270477
ENVTEST_K8S_VERSION = 1.36

.PHONY: generate
generate: ## Write what follows from the code: copies, resource definitions and the controller's rights.
	$(CONTROLLER_GEN) object paths=./api/...
	$(CONTROLLER_GEN) crd rbac:roleName=agentbox-controller paths=./... output:dir=charts/controller/templates

.PHONY: test
test: ## Run the tests, against a real Kubernetes API server.
	KUBEBUILDER_ASSETS="$$($(SETUP_ENVTEST) use $(ENVTEST_K8S_VERSION) --bin-dir "$(CURDIR)/bin" -p path)" go test ./...

.PHONY: lint
lint: ## Run the linter, which also checks the format.
	golangci-lint run
