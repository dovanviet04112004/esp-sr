"""Zipformer's activation constraints (Yao et al., ICLR 2024, appendix A.3; KEHOACH 3.12): terms added to the gradient
of an activation on its way back, the activation itself left as it is."""

from __future__ import annotations

import math

import torch
from torch import Tensor

TINY = 1e-20
RMS_PER_MAGNITUDE = math.sqrt(math.pi / 2)  # of a normal variable of mean zero
ERF_FIT = 1 / (math.sqrt(math.pi) * math.log(2))  # the inverse of erf as ERF_FIT atanh
PER_CHANNEL = (0, 2)  # the batch and the frames of an activation


def lean_of(positive: float) -> float:
    """The mean over the deviation of a channel whose values are positive in this share of the frames."""
    share = 2 * positive - 1
    return ERF_FIT * 0.5 * (math.log(1 + share + 1e-10) - math.log(1 - share + 1e-10))


def balanced(
    x: Tensor, grad: Tensor, positive: tuple[float, float], magnitude: tuple[float, float], strength: float
) -> Tensor:
    """grad with the Balancer's term at the activation x (batch, channels, frames): a push of every channel whose share
    of positive values or mean magnitude is out of its bounds back into them, each value's as large as strength times
    its own gradient, so that frames that learn nothing are not pushed."""
    square, mean = x.square().mean(PER_CHANNEL, keepdim=True), x.mean(PER_CHANNEL, keepdim=True)
    square = square.clamp_min(TINY)
    deviation = (square - mean.square()).clamp_min(TINY).sqrt()
    lean, rms = mean / deviation, square.sqrt()
    least, most = (lean_of(p) for p in positive)
    low, high = (RMS_PER_MAGNITUDE * m for m in magnitude)
    over = (lean > most).float() - (lean < least).float()
    loud = (rms > high).float() - (rms < low).float()
    push = over * (1 / deviation - mean * (x - mean) / deviation**3) + loud * x / square
    push = push * (strength / push.square().mean(PER_CHANNEL, keepdim=True).sqrt().clamp_min(TINY))
    return grad + grad.abs() * push


def limited(x: Tensor, grad: Tensor, most: float, weight: float) -> Tensor:
    """grad with that of weight times the mean distance by which values of x stand more than most off the mean of their
    last axis: attention's scores held in a range, as a penalty of its own size, since a softmax gone sharp passes back
    nothing a share could be taken of."""
    apart = x - x.mean(-1, keepdim=True)
    return grad + weight / x.numel() * apart.sign() * (apart.abs() > most)


def whitened(x: Tensor, grad: Tensor, most: float, strength: float, groups: int = 1) -> Tensor:
    """grad with the Whitener's term at the activation x (batch, channels, frames) when the eigenvalues of the
    covariance of x's channels, each group of them by itself, are more uneven than most, 1 where they are all alike: a
    push towards even ones, its norm strength times grad's."""
    batch, channels, frames = x.shape
    flat = x.transpose(1, 2).reshape(-1, groups, channels // groups).transpose(0, 1)
    centred = flat - flat.mean(1, keepdim=True)
    covariance = centred.transpose(1, 2) @ centred
    squares, trace = covariance.square().sum(), covariance.diagonal(dim1=1, dim2=2).sum().clamp_min(TINY)
    push = centred @ covariance - centred * (squares / trace)
    push = push.transpose(0, 1).reshape(batch, frames, channels).transpose(1, 2)
    push = push * (strength * grad.norm() / push.norm().clamp_min(TINY))
    return torch.where(squares * channels / trace.square() > most, grad + push, grad)
