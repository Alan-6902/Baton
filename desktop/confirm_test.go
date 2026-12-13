package main

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
)

func sampleSerenaPreview() SerenaPreviewSpec {
	spec := SerenaPreviewSpec{
		CanonicalRoot:        "/tmp/baton-drill-proj-alpha",
		RootIdentity:         "100:200:100:201:dir",
		SymlinkDetected:      false,
		ProjectID:            "proj-alpha",
		RootBindingID:        "root-alpha",
		Action:               "register",
		Origin:               "ui",
		FileCount:            30000,
		Languages:            []string{"typescript", "java"},
		HasJava:              true,
		AdmissionState:       "unregistered",
		DesiredState:         "unknown",
		ProcessState:         "unverified",
		HostPlanDigest:       strings.Repeat("a", 64),
		LoopbackTrustNotice:  "仅本机回环 127.0.0.1 监听，无 Bearer 网关，本机其他进程可能访问，非多用户隔离。",
		MissingSources:       []string{"managementSource", "python313", "serena", "certificates", "arm64Dependencies", "hostCompatibility"},
		IsolatedDrill:        true,
		RealExecutionEnabled: false,
	}
	spec.Fingerprint = ComputePreviewFingerprint(spec)
	return spec
}

func fullChecksFor(spec SerenaPreviewSpec) []string {
	checks := []string{"loopback-trust", "isolated-drill", "host-boundary"}
	if spec.HasJava {
		checks = append(checks, "java-memory-cost")
	}
	if spec.Action == "exempt-add" || spec.Action == "exempt-remove" {
		checks = append(checks, "whitelist-ui-boundary")
	}
	if spec.Action == "unregister" {
		checks = append(checks, "stopped-before-unregister")
	}
	return checks
}

func TestStalePreview(t *testing.T) {
	t.Run("30000文件可预览且30001与非法数拒绝", func(t *testing.T) {
		gate := NewConfirmGate()
		okSpec := sampleSerenaPreview()
		okSpec.FileCount = 30000
		okSpec.Fingerprint = ComputePreviewFingerprint(okSpec)
		fp, err := gate.RegisterPreview(okSpec)
		if err != nil || len(fp) != 64 || fp != okSpec.Fingerprint {
			t.Fatalf("30000 文件应允许登记预览，实际 fp=%q err=%v", fp, err)
		}
		decision := ConfirmDecision{
			Approved:           true,
			AcknowledgedChecks: fullChecksFor(okSpec),
			TargetRoot:         okSpec.CanonicalRoot,
			ProjectID:          okSpec.ProjectID,
			RootBindingID:      okSpec.RootBindingID,
			Action:             okSpec.Action,
			Origin:             okSpec.Origin,
			Fingerprint:        fp,
		}
		outcome, err := ConfirmAction(gate, okSpec, okSpec, decision)
		if err != nil || !outcome.Approved || !outcome.IsolatedDrill || outcome.RealExecutionEnabled || outcome.RealEffectApplied {
			t.Fatalf("30000 文件完整逐项确认应通过隔离演练且无真实副作用，实际 outcome=%+v err=%v", outcome, err)
		}
		if outcome.ReasonCode != "isolated-drill-only" {
			t.Fatalf("正例演练原因码应为 isolated-drill-only，实际 %q", outcome.ReasonCode)
		}

		overSpec := sampleSerenaPreview()
		overSpec.FileCount = 30001
		overSpec.Fingerprint = ComputePreviewFingerprint(overSpec)
		if _, err := gate.RegisterPreview(overSpec); !errors.Is(err, errConfirmRejected) {
			t.Fatalf("30001 文件应被拒绝登记预览，实际 err=%v", err)
		}
		overOut, err := ConfirmAction(gate, overSpec, overSpec, ConfirmDecision{
			Approved:           true,
			AcknowledgedChecks: fullChecksFor(overSpec),
			TargetRoot:         overSpec.CanonicalRoot,
			ProjectID:          overSpec.ProjectID,
			RootBindingID:      overSpec.RootBindingID,
			Action:             overSpec.Action,
			Origin:             overSpec.Origin,
			Fingerprint:        overSpec.Fingerprint,
		})
		if err == nil || overOut.Approved || overOut.ReasonCode != "over-limit" {
			t.Fatalf("30001 文件确认应拒绝为 over-limit，实际 outcome=%+v err=%v", overOut, err)
		}

		negSpec := sampleSerenaPreview()
		negSpec.FileCount = -1
		negSpec.Fingerprint = ComputePreviewFingerprint(negSpec)
		negOut, err := ConfirmAction(gate, negSpec, negSpec, ConfirmDecision{
			Approved:           true,
			AcknowledgedChecks: fullChecksFor(negSpec),
			TargetRoot:         negSpec.CanonicalRoot,
			ProjectID:          negSpec.ProjectID,
			RootBindingID:      negSpec.RootBindingID,
			Action:             negSpec.Action,
			Origin:             negSpec.Origin,
			Fingerprint:        negSpec.Fingerprint,
		})
		if err == nil || negOut.Approved || negOut.ReasonCode != "invalid-file-count" {
			t.Fatalf("非法负数文件数应拒绝为 invalid-file-count，实际 outcome=%+v err=%v", negOut, err)
		}
	})

	t.Run("软链与预览后换根拒绝", func(t *testing.T) {
		gate := NewConfirmGate()
		symSpec := sampleSerenaPreview()
		symSpec.SymlinkDetected = true
		symSpec.Fingerprint = ComputePreviewFingerprint(symSpec)
		if _, err := gate.RegisterPreview(symSpec); !errors.Is(err, errConfirmRejected) {
			t.Fatalf("软链项目根应拒绝登记预览，实际 err=%v", err)
		}

		preview := sampleSerenaPreview()
		fp, err := gate.RegisterPreview(preview)
		if err != nil {
			t.Fatalf("正常预览登记失败: %v", err)
		}
		swappedCurrent := preview
		swappedCurrent.RootIdentity = "100:999:100:998:dir"
		swappedCurrent.Fingerprint = ComputePreviewFingerprint(swappedCurrent)
		out, err := ConfirmAction(gate, preview, swappedCurrent, ConfirmDecision{
			Approved:           true,
			AcknowledgedChecks: fullChecksFor(preview),
			TargetRoot:         preview.CanonicalRoot,
			ProjectID:          preview.ProjectID,
			RootBindingID:      preview.RootBindingID,
			Action:             preview.Action,
			Origin:             preview.Origin,
			Fingerprint:        fp,
		})
		if err == nil || out.Approved || out.ReasonCode != "root-changed" {
			t.Fatalf("预览后换根应拒绝为 root-changed，实际 outcome=%+v err=%v", out, err)
		}

		// 预览后目录被替换为软链
		preview2 := sampleSerenaPreview()
		fp2, err := gate.RegisterPreview(preview2)
		if err != nil {
			t.Fatalf("二次预览登记失败: %v", err)
		}
		symCurrent := preview2
		symCurrent.SymlinkDetected = true
		out2, err := ConfirmAction(gate, preview2, symCurrent, ConfirmDecision{
			Approved:           true,
			AcknowledgedChecks: fullChecksFor(preview2),
			TargetRoot:         preview2.CanonicalRoot,
			ProjectID:          preview2.ProjectID,
			RootBindingID:      preview2.RootBindingID,
			Action:             preview2.Action,
			Origin:             preview2.Origin,
			Fingerprint:        fp2,
		})
		if err == nil || out2.Approved || out2.ReasonCode != "symlink-root-rejected" {
			t.Fatalf("预览后替换为软链应拒绝为 symlink-root-rejected，实际 outcome=%+v err=%v", out2, err)
		}
	})

	t.Run("确认后指纹改变与事实漂移拒绝", func(t *testing.T) {
		gate := NewConfirmGate()
		preview := sampleSerenaPreview()
		preview.FileCount = 120
		preview.Fingerprint = ComputePreviewFingerprint(preview)
		fp, err := gate.RegisterPreview(preview)
		if err != nil {
			t.Fatalf("预览登记失败: %v", err)
		}
		drifted := preview
		drifted.FileCount = 121
		drifted.Fingerprint = ComputePreviewFingerprint(drifted)
		out, err := ConfirmAction(gate, preview, drifted, ConfirmDecision{
			Approved:           true,
			AcknowledgedChecks: fullChecksFor(preview),
			TargetRoot:         preview.CanonicalRoot,
			ProjectID:          preview.ProjectID,
			RootBindingID:      preview.RootBindingID,
			Action:             preview.Action,
			Origin:             preview.Origin,
			Fingerprint:        fp,
		})
		if err == nil || out.Approved || out.ReasonCode != "stale-preview" {
			t.Fatalf("文件数变化导致指纹改变应拒绝为 stale-preview，实际 outcome=%+v err=%v", out, err)
		}
	})

	t.Run("跨根换项目身份与换动作拒绝", func(t *testing.T) {
		gate := NewConfirmGate()
		preview := sampleSerenaPreview()
		fp, err := gate.RegisterPreview(preview)
		if err != nil {
			t.Fatalf("预览登记失败: %v", err)
		}

		// 跨根复用
		crossOut, err := ConfirmAction(gate, preview, preview, ConfirmDecision{
			Approved:           true,
			AcknowledgedChecks: fullChecksFor(preview),
			TargetRoot:         "/tmp/baton-drill-proj-beta",
			ProjectID:          preview.ProjectID,
			RootBindingID:      preview.RootBindingID,
			Action:             preview.Action,
			Origin:             preview.Origin,
			Fingerprint:        fp,
		})
		if err == nil || crossOut.Approved || crossOut.ReasonCode != "cross-root-approval" {
			t.Fatalf("跨根复用应拒绝为 cross-root-approval，实际 outcome=%+v err=%v", crossOut, err)
		}

		// 换项目身份
		preview2 := sampleSerenaPreview()
		fp2, err := gate.RegisterPreview(preview2)
		if err != nil {
			t.Fatalf("登记失败: %v", err)
		}
		idOut, err := ConfirmAction(gate, preview2, preview2, ConfirmDecision{
			Approved:           true,
			AcknowledgedChecks: fullChecksFor(preview2),
			TargetRoot:         preview2.CanonicalRoot,
			ProjectID:          "proj-beta",
			RootBindingID:      preview2.RootBindingID,
			Action:             preview2.Action,
			Origin:             preview2.Origin,
			Fingerprint:        fp2,
		})
		if err == nil || idOut.Approved || idOut.ReasonCode != "project-mismatch" {
			t.Fatalf("错项目身份应拒绝为 project-mismatch，实际 outcome=%+v err=%v", idOut, err)
		}

		// 换动作
		preview3 := sampleSerenaPreview()
		fp3, err := gate.RegisterPreview(preview3)
		if err != nil {
			t.Fatalf("登记失败: %v", err)
		}
		actOut, err := ConfirmAction(gate, preview3, preview3, ConfirmDecision{
			Approved:           true,
			AcknowledgedChecks: fullChecksFor(preview3),
			TargetRoot:         preview3.CanonicalRoot,
			ProjectID:          preview3.ProjectID,
			RootBindingID:      preview3.RootBindingID,
			Action:             "unregister",
			Origin:             preview3.Origin,
			Fingerprint:        fp3,
		})
		if err == nil || actOut.Approved || actOut.ReasonCode != "action-mismatch" {
			t.Fatalf("换动作应拒绝为 action-mismatch，实际 outcome=%+v err=%v", actOut, err)
		}
	})

	t.Run("取消拒绝伪造漏勾与重放均不通过", func(t *testing.T) {
		gate := NewConfirmGate()

		// 取消
		pCancel := sampleSerenaPreview()
		fpCancel, err := gate.RegisterPreview(pCancel)
		if err != nil {
			t.Fatalf("登记失败: %v", err)
		}
		cancelOut, err := ConfirmAction(gate, pCancel, pCancel, ConfirmDecision{
			Approved:      false,
			Cancelled:     true,
			TargetRoot:    pCancel.CanonicalRoot,
			ProjectID:     pCancel.ProjectID,
			RootBindingID: pCancel.RootBindingID,
			Action:        pCancel.Action,
			Origin:        pCancel.Origin,
			Fingerprint:   fpCancel,
		})
		if err != nil || cancelOut.Approved || !cancelOut.Cancelled || cancelOut.ReasonCode != "cancelled" {
			t.Fatalf("取消应返回安全取消结果，实际 outcome=%+v err=%v", cancelOut, err)
		}

		// 拒绝
		pDeny := sampleSerenaPreview()
		fpDeny, err := gate.RegisterPreview(pDeny)
		if err != nil {
			t.Fatalf("登记失败: %v", err)
		}
		denyOut, err := ConfirmAction(gate, pDeny, pDeny, ConfirmDecision{
			Approved:      false,
			Cancelled:     false,
			TargetRoot:    pDeny.CanonicalRoot,
			ProjectID:     pDeny.ProjectID,
			RootBindingID: pDeny.RootBindingID,
			Action:        pDeny.Action,
			Origin:        pDeny.Origin,
			Fingerprint:   fpDeny,
		})
		if err == nil || denyOut.Approved || denyOut.ReasonCode != "permission-denied" {
			t.Fatalf("拒绝应返回 permission-denied，实际 outcome=%+v err=%v", denyOut, err)
		}

		// 漏勾 Java 内存成本项
		pMissingCheck := sampleSerenaPreview()
		fpMissing, err := gate.RegisterPreview(pMissingCheck)
		if err != nil {
			t.Fatalf("登记失败: %v", err)
		}
		missOut, err := ConfirmAction(gate, pMissingCheck, pMissingCheck, ConfirmDecision{
			Approved:           true,
			AcknowledgedChecks: []string{"loopback-trust", "isolated-drill", "host-boundary"},
			TargetRoot:         pMissingCheck.CanonicalRoot,
			ProjectID:          pMissingCheck.ProjectID,
			RootBindingID:      pMissingCheck.RootBindingID,
			Action:             pMissingCheck.Action,
			Origin:             pMissingCheck.Origin,
			Fingerprint:        fpMissing,
		})
		if err == nil || missOut.Approved || missOut.ReasonCode != "permission-denied" {
			t.Fatalf("漏勾 java-memory-cost 应拒绝，实际 outcome=%+v err=%v", missOut, err)
		}

		// 伪造（未在 gate 登记）
		forged := sampleSerenaPreview()
		forged.ProjectID = "proj-forged"
		forged.Fingerprint = ComputePreviewFingerprint(forged)
		forgedOut, err := ConfirmAction(gate, forged, forged, ConfirmDecision{
			Approved:           true,
			AcknowledgedChecks: fullChecksFor(forged),
			TargetRoot:         forged.CanonicalRoot,
			ProjectID:          forged.ProjectID,
			RootBindingID:      forged.RootBindingID,
			Action:             forged.Action,
			Origin:             forged.Origin,
			Fingerprint:        forged.Fingerprint,
		})
		if err == nil || forgedOut.Approved || forgedOut.ReasonCode != "forged-approval" {
			t.Fatalf("未登记的伪造预览应拒绝为 forged-approval，实际 outcome=%+v err=%v", forgedOut, err)
		}

		// 一次通过后重放拒绝
		pOnce := sampleSerenaPreview()
		pOnce.FileCount = 88
		pOnce.Fingerprint = ComputePreviewFingerprint(pOnce)
		fpOnce, err := gate.RegisterPreview(pOnce)
		if err != nil {
			t.Fatalf("登记失败: %v", err)
		}
		dOnce := ConfirmDecision{
			Approved:           true,
			AcknowledgedChecks: fullChecksFor(pOnce),
			TargetRoot:         pOnce.CanonicalRoot,
			ProjectID:          pOnce.ProjectID,
			RootBindingID:      pOnce.RootBindingID,
			Action:             pOnce.Action,
			Origin:             pOnce.Origin,
			Fingerprint:        fpOnce,
		}
		first, err := ConfirmAction(gate, pOnce, pOnce, dOnce)
		if err != nil || !first.Approved {
			t.Fatalf("首次确认应成功，实际 outcome=%+v err=%v", first, err)
		}
		replay, err := ConfirmAction(gate, pOnce, pOnce, dOnce)
		if err == nil || replay.Approved || replay.ReasonCode != "approval-replayed" {
			t.Fatalf("重复使用同一一次性确认应拒绝为 approval-replayed，实际 outcome=%+v err=%v", replay, err)
		}
	})

	t.Run("并发写互斥拒绝", func(t *testing.T) {
		gate := NewConfirmGate()
		p := sampleSerenaPreview()
		fp, err := gate.RegisterPreview(p)
		if err != nil {
			t.Fatalf("登记失败: %v", err)
		}
		release, ok := gate.AcquireRootLock(p.CanonicalRoot)
		if !ok {
			t.Fatalf("首次获取同根互斥锁应成功")
		}
		defer release()
		if _, second := gate.AcquireRootLock(p.CanonicalRoot); second {
			t.Fatalf("同根并发二次获取互斥锁应失败")
		}
		out, err := ConfirmAction(gate, p, p, ConfirmDecision{
			Approved:           true,
			AcknowledgedChecks: fullChecksFor(p),
			TargetRoot:         p.CanonicalRoot,
			ProjectID:          p.ProjectID,
			RootBindingID:      p.RootBindingID,
			Action:             p.Action,
			Origin:             p.Origin,
			Fingerprint:        fp,
		})
		if err == nil || out.Approved || out.ReasonCode != "concurrent-write" {
			t.Fatalf("同根写锁被占用时应拒绝为 concurrent-write，实际 outcome=%+v err=%v", out, err)
		}
	})

	t.Run("未停或状态未知禁止注销且停用意图保留", func(t *testing.T) {
		gate := NewConfirmGate()
		for _, badState := range []string{"running", "unknown", "unverified"} {
			spec := sampleSerenaPreview()
			spec.Action = "unregister"
			spec.AdmissionState = "registered"
			spec.DesiredState = "running"
			spec.ProcessState = badState
			spec.Fingerprint = ComputePreviewFingerprint(spec)
			if _, err := gate.RegisterPreview(spec); !errors.Is(err, errConfirmRejected) {
				t.Fatalf("进程状态为 %s 时 unregister 预览应被拒绝，实际 err=%v", badState, err)
			}
			out, err := ConfirmAction(gate, spec, spec, ConfirmDecision{
				Approved:           true,
				AcknowledgedChecks: fullChecksFor(spec),
				TargetRoot:         spec.CanonicalRoot,
				ProjectID:          spec.ProjectID,
				RootBindingID:      spec.RootBindingID,
				Action:             spec.Action,
				Origin:             spec.Origin,
				Fingerprint:        spec.Fingerprint,
			})
			if err == nil || out.Approved || out.ReasonCode != "not-stopped" {
				t.Fatalf("进程状态 %s 注销应拒绝为 not-stopped，实际 outcome=%+v err=%v", badState, out, err)
			}
		}

		// 明确停用后允许隔离注销演练，且停用意图保留、无真实副作用
		stopped := sampleSerenaPreview()
		stopped.Action = "unregister"
		stopped.AdmissionState = "registered"
		stopped.DesiredState = "stopped"
		stopped.ProcessState = "stopped"
		stopped.Fingerprint = ComputePreviewFingerprint(stopped)
		fp, err := gate.RegisterPreview(stopped)
		if err != nil {
			t.Fatalf("已停状态 unregister 预览应允许登记: %v", err)
		}
		out, err := ConfirmAction(gate, stopped, stopped, ConfirmDecision{
			Approved:           true,
			AcknowledgedChecks: fullChecksFor(stopped),
			TargetRoot:         stopped.CanonicalRoot,
			ProjectID:          stopped.ProjectID,
			RootBindingID:      stopped.RootBindingID,
			Action:             stopped.Action,
			Origin:             stopped.Origin,
			Fingerprint:        fp,
		})
		if err != nil || !out.Approved || out.RealEffectApplied || !out.DesiredStatePreserved {
			t.Fatalf("已停状态 unregister 隔离演练应通过且无真实副作用，实际 outcome=%+v err=%v", out, err)
		}
	})

	t.Run("白名单仅限受权UI与禁止解锁真实执行", func(t *testing.T) {
		gate := NewConfirmGate()
		cliExempt := sampleSerenaPreview()
		cliExempt.Action = "exempt-add"
		cliExempt.Origin = "cli"
		cliExempt.Fingerprint = ComputePreviewFingerprint(cliExempt)
		out, err := ConfirmAction(gate, cliExempt, cliExempt, ConfirmDecision{
			Approved:           true,
			AcknowledgedChecks: fullChecksFor(cliExempt),
			TargetRoot:         cliExempt.CanonicalRoot,
			ProjectID:          cliExempt.ProjectID,
			RootBindingID:      cliExempt.RootBindingID,
			Action:             cliExempt.Action,
			Origin:             "cli",
			Fingerprint:        cliExempt.Fingerprint,
		})
		if err == nil || out.Approved || out.ReasonCode != "ui-approval-required" {
			t.Fatalf("CLI 越权改白名单应拒绝为 ui-approval-required，实际 outcome=%+v err=%v", out, err)
		}

		uiExempt := cliExempt
		uiExempt.Origin = "ui"
		uiExempt.Fingerprint = ComputePreviewFingerprint(uiExempt)
		fp, err := gate.RegisterPreview(uiExempt)
		if err != nil {
			t.Fatalf("受权 UI 白名单边界预览应可登记: %v", err)
		}
		uiOut, err := ConfirmAction(gate, uiExempt, uiExempt, ConfirmDecision{
			Approved:           true,
			AcknowledgedChecks: fullChecksFor(uiExempt),
			TargetRoot:         uiExempt.CanonicalRoot,
			ProjectID:          uiExempt.ProjectID,
			RootBindingID:      uiExempt.RootBindingID,
			Action:             uiExempt.Action,
			Origin:             "ui",
			Fingerprint:        fp,
		})
		if err != nil || !uiOut.Approved || uiOut.RealEffectApplied {
			t.Fatalf("受权 UI 白名单逐项确认演练应通过且零写入，实际 outcome=%+v err=%v", uiOut, err)
		}

		// 试图解锁真实执行一律拒绝
		unlock := sampleSerenaPreview()
		unlock.RealExecutionEnabled = true
		unlock.IsolatedDrill = false
		unlock.Fingerprint = ComputePreviewFingerprint(unlock)
		unlockOut, err := ConfirmAction(gate, unlock, unlock, ConfirmDecision{
			Approved:           true,
			AcknowledgedChecks: fullChecksFor(unlock),
			TargetRoot:         unlock.CanonicalRoot,
			ProjectID:          unlock.ProjectID,
			RootBindingID:      unlock.RootBindingID,
			Action:             unlock.Action,
			Origin:             unlock.Origin,
			Fingerprint:        unlock.Fingerprint,
		})
		if err == nil || unlockOut.Approved || unlockOut.ReasonCode != "real-management-disabled" {
			t.Fatalf("企图解锁真实执行应拒绝为 real-management-disabled，实际 outcome=%+v err=%v", unlockOut, err)
		}
	})

	t.Run("Bridge层serena.preview到serena.confirm防未预览伪造重放与跨项目", func(t *testing.T) {
		fp := strings.Repeat("e", 64)
		var confirmHits int
		rt := startMockActionServer(t, func(req map[string]any) map[string]any {
			params, _ := req["params"].(map[string]any)
			action, _ := req["action"].(string)
			proj := map[string]any{"projectId": params["projectId"], "rootBindingId": params["rootBindingId"]}
			switch action {
			case "serena.preview":
				return map[string]any{
					"version": 1, "requestId": req["requestId"], "ok": true,
					"data": map[string]any{
						"project":              proj,
						"operation":            params["operation"],
						"previewFingerprint":   fp,
						"confirmable":          true,
						"isolatedDrill":        true,
						"realExecutionEnabled": false,
						"mutations":            0,
						"fileCount":            120,
						"maxFiles":             30000,
						"languages":            []any{"typescript"},
						"hasJava":              false,
						"admissionState":       "unregistered",
						"desiredState":         "unknown",
						"processState":         "unverified",
						"loopbackTrustNotice":  "仅本机回环 127.0.0.1 监听，无 Bearer 网关。",
						"missingSources":       []any{"managementSource", "python313"},
						"requiredChecks": []any{
							map[string]any{"id": "loopback-trust", "label": "确认本机回环信任边界"},
							map[string]any{"id": "isolated-drill", "label": "确认仅隔离演练无真实写入"},
							map[string]any{"id": "host-boundary", "label": "确认宿主五类配置与 Antigravity 外部 Hook 边界"},
						},
						"hostBindings": []any{
							map[string]any{"host": "claude", "management": "project-file", "action": "set-http", "preservedMcpCount": 1},
							map[string]any{"host": "agy", "management": "external-hook", "action": "external-hook-managed", "preservedMcpCount": 0},
						},
						"whitelistUiOnly": true,
						"reasonCode":      "preview-ready",
					},
				}
			case "serena.confirm":
				confirmHits++
				return map[string]any{
					"version": 1, "requestId": req["requestId"], "ok": true,
					"data": map[string]any{
						"project":               proj,
						"operation":             params["operation"],
						"previewFingerprint":    params["previewFingerprint"],
						"outcome":               "drill-validated",
						"isolatedDrill":         true,
						"realExecutionEnabled":  false,
						"realEffectApplied":     false,
						"mutations":             0,
						"desiredStatePreserved": true,
						"reasonCode":            "isolated-drill-only",
						"notice":                "隔离演练通过门禁，真实管理未启用，未发生写入。",
					},
				}
			default:
				return map[string]any{"version": 1, "requestId": req["requestId"], "ok": false, "code": "action-unavailable"}
			}
		})
		bridge := &Bridge{runtime: rt}
		t.Cleanup(func() { _ = bridge.ServiceShutdown() })

		// 未经 preview 直接发 serena.confirm 必须在 Bridge 层被拦，不触达服务端
		unpreviewed := []byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"serena.confirm","params":{"projectId":"proj-1","rootBindingId":"root-1","operation":"register","previewFingerprint":"` + fp + `","decision":"approve","acknowledgedChecks":["loopback-trust","isolated-drill","host-boundary"]}}`)
		if reply, err := bridge.Call(unpreviewed); !errors.Is(err, errBridgeRejected) || reply != nil {
			t.Fatalf("未先 preview 的 serena.confirm 应在 Bridge 层拒绝，实际 reply=%q err=%v", reply, err)
		}
		if confirmHits != 0 {
			t.Fatalf("未先 preview 的确认不应触达服务端，实际命中 %d 次", confirmHits)
		}

		// 先合法 preview
		prevReq := []byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"serena.preview","params":{"projectId":"proj-1","rootBindingId":"root-1","operation":"register"}}`)
		prevReply, err := bridge.Call(prevReq)
		if err != nil {
			t.Fatalf("合法 serena.preview 失败: %v", err)
		}
		var prevDecoded map[string]any
		if err := json.Unmarshal(prevReply, &prevDecoded); err != nil || prevDecoded["ok"] != true {
			t.Fatalf("serena.preview 应返回 ok=true，实际 %s", prevReply)
		}

		// 跨项目或换动作提交 confirm 必须在 Bridge 层拦截
		wrongAction := []byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"serena.confirm","params":{"projectId":"proj-1","rootBindingId":"root-1","operation":"unregister","previewFingerprint":"` + fp + `","decision":"approve","acknowledgedChecks":["loopback-trust"]}}`)
		if reply, err := bridge.Call(wrongAction); !errors.Is(err, errBridgeRejected) || reply != nil {
			t.Fatalf("换动作 confirm 应在 Bridge 层拒绝，实际 reply=%q err=%v", reply, err)
		}
		wrongProj := []byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"serena.confirm","params":{"projectId":"proj-other","rootBindingId":"root-other","operation":"register","previewFingerprint":"` + fp + `","decision":"approve","acknowledgedChecks":["loopback-trust"]}}`)
		if reply, err := bridge.Call(wrongProj); !errors.Is(err, errBridgeRejected) || reply != nil {
			t.Fatalf("跨项目 confirm 应在 Bridge 层拒绝，实际 reply=%q err=%v", reply, err)
		}

		// 匹配项目、动作与指纹的首次 confirm 通过
		okConfirm := []byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"serena.confirm","params":{"projectId":"proj-1","rootBindingId":"root-1","operation":"register","previewFingerprint":"` + fp + `","decision":"approve","acknowledgedChecks":["loopback-trust","isolated-drill","host-boundary"]}}`)
		okReply, err := bridge.Call(okConfirm)
		if err != nil {
			t.Fatalf("匹配预览的首次 serena.confirm 应通过: %v", err)
		}
		var okDecoded map[string]any
		if err := json.Unmarshal(okReply, &okDecoded); err != nil || okDecoded["ok"] != true {
			t.Fatalf("serena.confirm 应返回 ok=true，实际 %s", okReply)
		}

		// 重放同一指纹必须在 Bridge 层被拒，不再触达服务端
		replayConfirm := []byte(`{"version":1,"requestId":"` + newRequestID() + `","action":"serena.confirm","params":{"projectId":"proj-1","rootBindingId":"root-1","operation":"register","previewFingerprint":"` + fp + `","decision":"approve","acknowledgedChecks":["loopback-trust","isolated-drill","host-boundary"]}}`)
		if reply, err := bridge.Call(replayConfirm); !errors.Is(err, errBridgeRejected) || reply != nil {
			t.Fatalf("重放同一 previewFingerprint 应在 Bridge 层拒绝，实际 reply=%q err=%v", reply, err)
		}
		if confirmHits != 1 {
			t.Fatalf("服务端应恰好收到 1 次合法 confirm，实际 %d 次", confirmHits)
		}
	})
}
