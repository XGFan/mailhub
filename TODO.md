# TODO

- [ ] 清理 infra `k8s/apps/mailhub/mailhub-secret.enc.yaml` 里旧的 `CLIENT_API_KEYS`：程序面已改读 `mailhub-client-keys`（Deployment 的 env 覆盖 envFrom），旧值不再生效；下次解密该文件时删掉。
